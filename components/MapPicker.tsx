
import React, { useState, useCallback, useEffect, useRef } from 'react';
import { motion } from 'framer-motion';
import { MapPin, LocateFixed } from 'lucide-react';
import { MapContainer, Marker, TileLayer, useMap, useMapEvents } from 'react-leaflet';
import { getCurrentLocation, reverseGeocode } from '../utils/location';
import { selectedLocationMarkerIcon, userLocationMarkerIcon } from '../utils/leaflet';

interface MapPickerProps {
    onLocationSelect: (lat: number, lng: number, address: string) => void;
}

const DEFAULT_CENTER: [number, number] = [13.0827, 80.2707];

/* Internal component: listens for map clicks and places a marker */
const ClickHandler: React.FC<{
    selectedPos: [number, number] | null;
    onPick: (lat: number, lng: number) => void;
}> = ({ selectedPos, onPick }) => {
    useMapEvents({
        click(event) {
            onPick(event.latlng.lat, event.latlng.lng);
        },
    });

    if (!selectedPos) return null;
    return <Marker position={selectedPos} icon={selectedLocationMarkerIcon} />;
};

/* Internal component: fly map to a position */
const FlyTo: React.FC<{ center: [number, number]; zoom?: number }> = ({ center, zoom = 16 }) => {
    const map = useMap();
    const prevRef = useRef<string>('');

    // Fix grey tiles when container is first rendered
    useEffect(() => {
        const timer = setTimeout(() => map.invalidateSize(), 200);
        return () => clearTimeout(timer);
    }, [map]);

    useEffect(() => {
        const key = `${center[0].toFixed(6)},${center[1].toFixed(6)}`;
        if (key !== prevRef.current) {
            prevRef.current = key;
            map.invalidateSize();
            map.flyTo(center, zoom, { duration: 0.5 });
        }
    }, [map, center, zoom]);

    return null;
};

const MapPicker: React.FC<MapPickerProps> = ({ onLocationSelect }) => {
    const [selectedPos, setSelectedPos] = useState<[number, number] | null>(null);
    const [userPos, setUserPos] = useState<[number, number] | null>(null);
    const [flyTarget, setFlyTarget] = useState<[number, number]>(DEFAULT_CENTER);
    const [address, setAddress] = useState('Getting your location…');
    const [isLocating, setIsLocating] = useState(false);
    const initDone = useRef(false);

    // On mount, immediately get user's real location and center the map there
    useEffect(() => {
        if (initDone.current) return;
        initDone.current = true;

        let cancelled = false;

        const init = async () => {
            try {
                const loc = await getCurrentLocation();
                if (cancelled) return;
                const pos: [number, number] = [loc.lat, loc.lng];
                setUserPos(pos);
                setSelectedPos(pos);
                setFlyTarget(pos);

                // Reverse geocode for address
                try {
                    const addr = await reverseGeocode(loc.lat, loc.lng);
                    if (cancelled) return;
                    const shortAddr = addr.split(',').slice(0, 3).join(',').trim();
                    setAddress(shortAddr || 'Your Current Location');
                    onLocationSelect(loc.lat, loc.lng, shortAddr || 'Your Current Location');
                } catch {
                    if (!cancelled) {
                        setAddress('Your Current Location');
                        onLocationSelect(loc.lat, loc.lng, 'Your Current Location');
                    }
                }
            } catch {
                if (!cancelled) {
                    setAddress('Tap map to set pickup location');
                }
            }
        };

        void init();
        return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const handleMapPick = useCallback(async (lat: number, lng: number) => {
        const pos: [number, number] = [lat, lng];
        setSelectedPos(pos);
        setFlyTarget(pos);

        try {
            const addr = await reverseGeocode(lat, lng);
            const shortAddr = addr.split(',').slice(0, 3).join(',').trim();
            setAddress(shortAddr || `${lat.toFixed(4)}, ${lng.toFixed(4)}`);
            onLocationSelect(lat, lng, shortAddr || `${lat.toFixed(4)}, ${lng.toFixed(4)}`);
        } catch {
            const fallbackAddr = `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
            setAddress(fallbackAddr);
            onLocationSelect(lat, lng, fallbackAddr);
        }
    }, [onLocationSelect]);

    const handleUseCurrentLocation = useCallback(async () => {
        setIsLocating(true);
        try {
            const loc = await getCurrentLocation();
            const pos: [number, number] = [loc.lat, loc.lng];
            setUserPos(pos);
            setSelectedPos(pos);
            setFlyTarget(pos);

            try {
                const addr = await reverseGeocode(loc.lat, loc.lng);
                const shortAddr = addr.split(',').slice(0, 3).join(',').trim();
                setAddress(shortAddr || 'Your Current Location');
                onLocationSelect(loc.lat, loc.lng, shortAddr || 'Your Current Location');
            } catch {
                setAddress('Your Current Location');
                onLocationSelect(loc.lat, loc.lng, 'Your Current Location');
            }
        } catch {
            setAddress('Unable to get GPS — tap the map instead');
        } finally {
            setIsLocating(false);
        }
    }, [onLocationSelect]);

    return (
        <div className="space-y-3">
            <label className="text-[11px] font-black text-ios-systemGray uppercase tracking-widest px-1 flex items-center gap-2">
                <MapPin size={12} /> Pickup Location
            </label>

            <div className="glass-panel rounded-[2rem] overflow-hidden shadow-lg shadow-black/5">
                {/* Real Leaflet Map */}
                <div className="relative w-full h-48 overflow-hidden">
                    <MapContainer
                        center={flyTarget}
                        zoom={16}
                        className="h-full w-full relative z-0"
                        scrollWheelZoom
                        zoomControl={false}
                    >
                        <TileLayer
                            attribution='&copy; OpenStreetMap contributors'
                            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                        />
                        <FlyTo center={flyTarget} zoom={16} />
                        <ClickHandler
                            selectedPos={selectedPos}
                            onPick={(lat, lng) => { void handleMapPick(lat, lng); }}
                        />
                        {/* Show user's live position as a blue dot */}
                        {userPos && (
                            <Marker position={userPos} icon={userLocationMarkerIcon} />
                        )}
                    </MapContainer>
                </div>

                {/* Address Bar */}
                <div className="px-5 py-4 border-t border-black/5 dark:border-white/5 flex items-center justify-between">
                    <div className="flex items-center gap-3 flex-1 min-w-0">
                        <div className="w-8 h-8 rounded-xl bg-ios-blue/10 flex items-center justify-center shrink-0">
                            <MapPin size={16} className="text-ios-blue" />
                        </div>
                        <div className="min-w-0">
                            <p className="text-sm font-bold truncate">{address}</p>
                            <p className="text-[10px] text-ios-systemGray font-medium">Tap the map to adjust</p>
                        </div>
                    </div>

                    <motion.button
                        whileTap={{ scale: 0.9 }}
                        onClick={() => void handleUseCurrentLocation()}
                        disabled={isLocating}
                        className="shrink-0 flex items-center gap-1.5 px-3 py-2 rounded-xl bg-ios-blue/10 text-ios-blue text-[11px] font-bold disabled:opacity-50"
                    >
                        <LocateFixed size={14} className={isLocating ? 'animate-spin' : ''} />
                        {isLocating ? 'Locating…' : 'Use GPS'}
                    </motion.button>
                </div>
            </div>
        </div>
    );
};

export default MapPicker;
