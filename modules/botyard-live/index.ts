import { requireOptionalNativeModule } from 'expo';

/** The Android live line (android/): a foreground service on one stream to the door. Null where it is not built in. */
type Live = { start(config: string): void; stop(): void; line(): string; authenticate(title: string): Promise<boolean> };

export default requireOptionalNativeModule<Live>('BotyardLive');
