// Temporary stub until the device module lands; same signature.
export async function getVideoMeta(_file: File): Promise<{ durationSec: number; posterUrl: string }> {
  throw new Error("getVideoMeta is not implemented yet");
}
