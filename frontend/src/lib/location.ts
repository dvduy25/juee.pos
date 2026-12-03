export type DevicePosition = { latitude: number; longitude: number; accuracy: number; measuredAt: number };
export class LocationPermissionError extends Error {}

const positionOptions = { enableHighAccuracy: true, maximumAge: 0, timeout: 12000 };

function readPosition({ coords, timestamp }: GeolocationPosition): DevicePosition {
  return { latitude: coords.latitude, longitude: coords.longitude, accuracy: coords.accuracy, measuredAt: Math.round(timestamp) };
}

function positionError(error: GeolocationPositionError) {
  if (error.code === error.PERMISSION_DENIED) return new LocationPermissionError('Hãy cấp quyền vị trí chính xác cho trang này rồi thử lại.');
  return new Error(error.code === error.TIMEOUT ? 'Thiết bị chưa lấy được vị trí kịp thời. Hãy bật vị trí và thử lại.' :
      'Thiết bị chưa xác định được vị trí. Hãy bật vị trí chính xác và thử lại.');
}

export function currentPosition() {
  if (!window.isSecureContext || !navigator.geolocation) {
    return Promise.reject(new Error('Mở trang bằng HTTPS để sử dụng vị trí trên thiết bị này.'));
  }
  return new Promise<DevicePosition>((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(position => resolve(readPosition(position)), error => reject(positionError(error)), positionOptions);
  });
}

export function watchLocation(onPosition: (position: DevicePosition) => void, onUnavailable: (error: Error) => void) {
  const id = navigator.geolocation.watchPosition(position => onPosition(readPosition(position)), error => {
    if (error.code !== error.TIMEOUT) onUnavailable(positionError(error));
  }, positionOptions);
  return () => navigator.geolocation.clearWatch(id);
}
