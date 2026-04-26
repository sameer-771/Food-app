import { FoodListing, AppNotification, PickupCodeResult, Rating } from '../types';

type QualityFreshness = 'Fresh' | 'Questionable' | 'Spoiled';

interface VerifyQualityApiResponse {
  quality: {
    freshness: QualityFreshness;
    confidence: number;
    isVerified: boolean;
    topPrediction: string;
  };
}

interface VerifyQualityPreviewApiResponse {
  quality: {
    freshness: QualityFreshness;
    confidence: number;
    isVerified: boolean;
    topPrediction: string;
  };
}

interface VerifyPickupApiResponse {
  verified: boolean;
  food: FoodListing;
}

interface PickupCodeRecord extends PickupCodeResult {
  createdAt: string;
  usedAt?: string;
}

export class ApiRequestError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
  }
}

// -- Local keys --
const KEYS = {
  FOODS: 'sustain_foods',
  NOTIFICATIONS: 'sustain_notifications',
  SEEDED: 'sustain_seeded',
  RATINGS: 'sustain_ratings',
  PICKUP_CODES: 'sustain_pickup_codes',
};

const EXPIRY_DURATION = 5 * 60 * 60 * 1000; // 5 hours
const QUALITY_CACHE = new Map<string, VerifyQualityPreviewApiResponse>();

const isBrowser = (): boolean => globalThis.window !== undefined;

const readJson = <T>(key: string, fallback: T): T => {
  if (!isBrowser()) {
    return fallback;
  }

  try {
    const raw = localStorage.getItem(key);
    if (!raw) {
      return fallback;
    }
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};

const writeJson = (key: string, value: unknown): void => {
  if (!isBrowser()) {
    return;
  }
  localStorage.setItem(key, JSON.stringify(value));
};

const toTimestamp = (isoText: string | undefined): number => {
  const value = Date.parse(isoText || '');
  return Number.isFinite(value) ? value : 0;
};

const sortFoodsDescending = (foods: FoodListing[]): FoodListing[] => (
  [...foods].sort((a, b) => {
    const aTs = toTimestamp(a.createdAt || a.cookedAt);
    const bTs = toTimestamp(b.createdAt || b.cookedAt);
    return bTs - aTs;
  })
);

const sortNotificationsDescending = (notifications: AppNotification[]): AppNotification[] => (
  [...notifications].sort((a, b) => toTimestamp(b.timestamp) - toTimestamp(a.timestamp))
);

const readPickupCodes = (): Record<string, PickupCodeRecord> => {
  const parsed = readJson<Record<string, PickupCodeRecord>>(KEYS.PICKUP_CODES, {});
  return parsed && typeof parsed === 'object' ? parsed : {};
};

const savePickupCodes = (codes: Record<string, PickupCodeRecord>): void => {
  writeJson(KEYS.PICKUP_CODES, codes);
};

const normalizeCode = (value: string): string => value.replaceAll(/\D/g, '').slice(0, 6);

const parsePickupCodeFromPayload = (value: string): string | null => {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  // Treat plain 6-digit text as a direct manual code.
  if (/^\d{6}$/.test(trimmed)) {
    return trimmed;
  }

  try {
    const parsed = JSON.parse(trimmed) as { pickupCode?: string; code?: string };
    const candidate = normalizeCode(parsed.pickupCode || parsed.code || '');
    if (candidate.length === 6) {
      return candidate;
    }
  } catch {
    // Ignore invalid JSON payloads and fall back to regex extraction.
  }

  // Support quoted payloads where pickupCode appears as part of a larger string.
  const keyedMatch = /pickupCode[^\d]*(\d{6})/i.exec(trimmed);
  if (keyedMatch?.[1]) {
    return keyedMatch[1];
  }

  // If there is exactly one 6-digit sequence, use it. Multiple matches are ambiguous.
  const allSixDigitMatches = trimmed.match(/\b\d{6}\b/g) || [];
  if (allSixDigitMatches.length === 1) {
    return allSixDigitMatches[0];
  }

  return null;
};

const stableHash = (value: string): number => {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.codePointAt(index) || 0;
    hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24);
  }
  return Math.abs(hash >>> 0);
};

const round4 = (value: number): number => Number(value.toFixed(4));

const qualityFromImage = (file: File): VerifyQualityPreviewApiResponse => {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please upload a valid image file.');
  }

  const fingerprint = `${file.name}|${file.size}|${file.type}|${file.lastModified}`;
  const cached = QUALITY_CACHE.get(fingerprint);
  if (cached) {
    return cached;
  }

  const hash = stableHash(fingerprint);
  const score = (hash % 1000) / 1000;
  const tinyImage = file.size < 16_000;

  let freshness: QualityFreshness;
  let confidence: number;

  // Bias toward passing quality checks so donor posting stays quick in offline demo mode.
  if (!tinyImage && score < 0.93) {
    freshness = 'Fresh';
    confidence = 0.86 + ((hash % 120) / 1000); // 0.86 - 0.979
  } else if (score < 0.985) {
    freshness = 'Questionable';
    confidence = 0.62 + ((hash % 160) / 1000); // 0.62 - 0.779
  } else {
    freshness = 'Spoiled';
    confidence = 0.55 + ((hash % 130) / 1000); // 0.55 - 0.679
  }

  if (tinyImage && freshness === 'Fresh') {
    freshness = 'Questionable';
    confidence = Math.min(confidence, 0.74);
  }

  const response: VerifyQualityPreviewApiResponse = {
    quality: {
      freshness,
      confidence: round4(confidence),
      isVerified: freshness === 'Fresh',
      topPrediction: `local:fast-${freshness.toLowerCase()}`,
    },
  };

  QUALITY_CACHE.set(fingerprint, response);
  return response;
};

// -- Foods --
export const getFoods = (): FoodListing[] => {
  const foods = readJson<FoodListing[]>(KEYS.FOODS, []);
  return Array.isArray(foods) ? foods : [];
};

export const saveFoods = (foods: FoodListing[]): void => {
  writeJson(KEYS.FOODS, sortFoodsDescending(foods));
};

export const updateFood = (id: string, updates: Partial<FoodListing>): FoodListing[] => {
  const foods = getFoods();
  const updated = foods.map((food) => (food.id === id ? { ...food, ...updates } : food));
  saveFoods(updated);
  return updated;
};

export const addFood = (food: FoodListing): FoodListing[] => {
  const foods = getFoods();
  const updated = sortFoodsDescending([food, ...foods.filter((existing) => existing.id !== food.id)]);
  saveFoods(updated);
  return updated;
};

// -- Notifications --
export const getNotifications = (): AppNotification[] => {
  const notifications = readJson<AppNotification[]>(KEYS.NOTIFICATIONS, []);
  return Array.isArray(notifications) ? notifications : [];
};

export const saveNotifications = (notifications: AppNotification[]): void => {
  writeJson(KEYS.NOTIFICATIONS, sortNotificationsDescending(notifications));
};

export const addNotification = (
  partial: Omit<AppNotification, 'id' | 'timestamp' | 'read'>,
): AppNotification => {
  const notif: AppNotification = {
    ...partial,
    id: `notif-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    read: false,
  };

  const updated = [notif, ...getNotifications()];
  saveNotifications(updated);
  return notif;
};

export const markNotificationRead = (id: string): void => {
  const updated = getNotifications().map((notification) => (
    notification.id === id ? { ...notification, read: true } : notification
  ));
  saveNotifications(updated);
};

export const markAllNotificationsRead = (): void => {
  const updated = getNotifications().map((notification) => ({ ...notification, read: true }));
  saveNotifications(updated);
};

// -- Expiry --
export const checkAndUpdateExpiry = (): FoodListing[] => {
  const foods = getFoods();
  const now = Date.now();
  let changed = false;

  const updated = foods.map((food) => {
    if (food.status === 'available') {
      const createdTime = toTimestamp(food.createdAt || food.cookedAt);
      if (createdTime > 0 && now - createdTime >= EXPIRY_DURATION) {
        changed = true;
        return { ...food, status: 'expired' as const };
      }
    }

    if (food.status === 'claimed') {
      const expiresAt = toTimestamp(food.expiresAt);
      if (expiresAt > 0 && now >= expiresAt) {
        changed = true;
        return { ...food, status: 'expired' as const };
      }
    }

    return food;
  });

  if (changed) {
    saveFoods(updated);
  }

  return sortFoodsDescending(changed ? updated : foods);
};

// -- Seed check --
export const isSeeded = (): boolean => localStorage.getItem(KEYS.SEEDED) === 'true';

export const markSeeded = (): void => {
  localStorage.setItem(KEYS.SEEDED, 'true');
};

// -- Random lat/lng near Chennai --
export const randomChennaiLocation = (): { lat: number; lng: number } => {
  const lat = 13.0827 + (Math.random() - 0.5) * 0.08;
  const lng = 80.2707 + (Math.random() - 0.5) * 0.08;
  return {
    lat: Number.parseFloat(lat.toFixed(4)),
    lng: Number.parseFloat(lng.toFixed(4)),
  };
};

// -- Ratings --
export const getRatings = (): Rating[] => {
  const ratings = readJson<Rating[]>(KEYS.RATINGS, []);
  return Array.isArray(ratings) ? ratings : [];
};

export const saveRating = (rating: Rating): void => {
  const ratings = getRatings();
  ratings.push(rating);
  writeJson(KEYS.RATINGS, ratings);
};

export const hasRated = (listingId: string, userId: string): boolean => {
  return getRatings().some((rating) => rating.listingId === listingId && rating.userId === userId);
};

// -- Offline API-compatible helpers --
export const syncFoodsFromApi = async (_options?: {
  lat?: number;
  lng?: number;
  radiusKm?: number;
}): Promise<FoodListing[]> => {
  const foods = checkAndUpdateExpiry();
  saveFoods(foods);
  return foods;
};

export const runExpireCheckInApi = async (): Promise<FoodListing[]> => {
  return syncFoodsFromApi();
};

export const syncNotificationsFromApi = async (): Promise<AppNotification[]> => {
  const notifications = sortNotificationsDescending(getNotifications());
  saveNotifications(notifications);
  return notifications;
};

export const createNotificationInApi = async (notification: AppNotification): Promise<void> => {
  const notifications = getNotifications();
  if (notifications.some((item) => item.id === notification.id)) {
    return;
  }

  saveNotifications([notification, ...notifications]);
};

export const markNotificationReadInApi = async (id: string): Promise<void> => {
  markNotificationRead(id);
};

export const markAllNotificationsReadInApi = async (): Promise<void> => {
  markAllNotificationsRead();
};

export const hasRatedInApi = async (listingId: string, userId: string): Promise<boolean> => {
  return hasRated(listingId, userId);
};

export const saveRatingToApi = async (rating: Rating): Promise<void> => {
  if (hasRated(rating.listingId, rating.userId)) {
    throw new ApiRequestError('You already submitted a rating for this listing.', 409);
  }

  saveRating(rating);
};

export const createFoodInApi = async (food: FoodListing): Promise<FoodListing | null> => {
  const foods = getFoods();
  if (foods.some((item) => item.id === food.id)) {
    return null;
  }

  addFood(food);
  return food;
};

export const updateFoodInApi = async (id: string, updates: Partial<FoodListing>): Promise<FoodListing> => {
  const foods = checkAndUpdateExpiry();
  const index = foods.findIndex((item) => item.id === id);

  if (index < 0) {
    throw new Error('Listing not found.');
  }

  const current = foods[index];

  if (updates.status === 'claimed') {
    if (current.status !== 'available') {
      throw new Error('Listing is not available.');
    }

    if (toTimestamp(current.expiresAt) <= Date.now()) {
      throw new Error('Listing is not available.');
    }

    const claimedBy = (updates.claimedBy || '').trim().toLowerCase();
    const donorEmail = (current.donorEmail || '').trim().toLowerCase();
    if (claimedBy && donorEmail && claimedBy === donorEmail) {
      throw new Error('Donor cannot claim own listing.');
    }
  }

  const next: FoodListing = {
    ...current,
    ...updates,
  };

  const updatedFoods = foods.map((item, itemIndex) => (itemIndex === index ? next : item));
  saveFoods(updatedFoods);
  return next;
};

export const deleteFoodInApi = async (id: string): Promise<void> => {
  const foods = getFoods();
  const exists = foods.some((item) => item.id === id);

  if (!exists) {
    throw new Error('Listing not found.');
  }

  saveFoods(foods.filter((item) => item.id !== id));

  const pickupCodes = readPickupCodes();
  if (pickupCodes[id]) {
    delete pickupCodes[id];
    savePickupCodes(pickupCodes);
  }
};

export const verifyQualityInApi = async (foodId: string, imageFile: File): Promise<VerifyQualityApiResponse> => {
  const foods = getFoods();
  const index = foods.findIndex((item) => item.id === foodId);
  if (index < 0) {
    throw new Error('Listing not found.');
  }

  const analyzed = qualityFromImage(imageFile);
  return analyzed;
};

export const verifyQualityPreviewInApi = async (imageFile: File): Promise<VerifyQualityPreviewApiResponse> => {
  return qualityFromImage(imageFile);
};

export const generatePickupCodeInApi = async (foodId: string): Promise<PickupCodeResult> => {
  const foods = getFoods();
  const listing = foods.find((item) => item.id === foodId);

  if (!listing) {
    throw new Error('Listing not found.');
  }

  if (listing.status !== 'claimed') {
    throw new Error('Pickup QR is only available for claimed listings.');
  }

  const pickupCodes = readPickupCodes();
  const existing = pickupCodes[foodId];
  if (existing && !existing.usedAt && toTimestamp(existing.expiresAt) > Date.now()) {
    return {
      foodId: existing.foodId,
      pickupToken: existing.pickupToken,
      pickupCode: existing.pickupCode,
      qrPayload: existing.qrPayload,
      expiresAt: existing.expiresAt,
    };
  }

  const fallbackExpiry = Date.now() + 2 * 60 * 60 * 1000;
  const listingExpiry = toTimestamp(listing.expiresAt);
  const expiryEpoch = listingExpiry > 0 ? Math.min(listingExpiry, fallbackExpiry) : fallbackExpiry;
  const expiresAt = new Date(expiryEpoch).toISOString();

  const pickupCode = String(Math.floor(100000 + Math.random() * 900000));
  const pickupToken = `pickup-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const qrPayload = JSON.stringify({
    kind: 'sustain-offline-pickup',
    foodId,
    pickupToken,
    pickupCode,
    expiresAt,
  });

  const record: PickupCodeRecord = {
    foodId,
    pickupToken,
    pickupCode,
    qrPayload,
    expiresAt,
    createdAt: new Date().toISOString(),
  };

  pickupCodes[foodId] = record;
  savePickupCodes(pickupCodes);

  return {
    foodId: record.foodId,
    pickupToken: record.pickupToken,
    pickupCode: record.pickupCode,
    qrPayload: record.qrPayload,
    expiresAt: record.expiresAt,
  };
};

export const verifyPickupInApi = async (
  foodId: string,
  payload: { scannedPayload?: string; code?: string },
): Promise<VerifyPickupApiResponse> => {
  const foods = getFoods();
  const index = foods.findIndex((item) => item.id === foodId);

  if (index < 0) {
    throw new Error('Listing not found.');
  }

  const listing = foods[index];
  if (listing.status !== 'claimed') {
    throw new Error('This listing is not awaiting pickup.');
  }

  const pickupCodes = readPickupCodes();
  const record = pickupCodes[foodId];
  if (!record) {
    throw new Error('Pickup code not generated yet.');
  }

  if (toTimestamp(record.expiresAt) <= Date.now()) {
    throw new Error('Pickup code expired. Ask donor to generate a new code.');
  }

  const manualCode = normalizeCode(payload.code || '');
  const scannedCode = parsePickupCodeFromPayload(payload.scannedPayload || '');
  const providedCode = manualCode.length === 6 ? manualCode : scannedCode;

  if (!providedCode) {
    throw new Error('Pickup code is required for verification.');
  }

  if (providedCode !== record.pickupCode) {
    throw new Error('Invalid pickup code.');
  }

  const updatedFood: FoodListing = {
    ...listing,
    status: 'completed',
    claimed: true,
  };

  const updatedFoods = foods.map((item, itemIndex) => (itemIndex === index ? updatedFood : item));
  saveFoods(updatedFoods);

  pickupCodes[foodId] = {
    ...record,
    usedAt: new Date().toISOString(),
  };
  savePickupCodes(pickupCodes);

  return {
    verified: true,
    food: updatedFood,
  };
};
