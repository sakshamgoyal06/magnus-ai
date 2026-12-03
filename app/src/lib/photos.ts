import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";

/**
 * Photos are shrunk on the phone before they're queued: phone cameras shoot 12–200 MP, which is
 * slow to upload on mobile data and past what the model accepts (8000 px a side, 5 MB). 1600 px
 * on the long side keeps text in a photo readable.
 */
const MAX_SIDE = 1600;

export async function preparePhoto(uri: string): Promise<string> {
  try {
    const ctx = ImageManipulator.manipulate(uri, { maxWidth: MAX_SIDE, maxHeight: MAX_SIDE });
    const img = await ctx.renderAsync();
    const out = await img.saveAsync({ compress: 0.72, format: SaveFormat.JPEG });
    return out.uri;
  } catch {
    return uri; // the server still gets the original
  }
}

export const PICKER_OPTS: ImagePicker.ImagePickerOptions = { mediaTypes: ["images"], quality: 0.8, exif: false };

/**
 * Android can close LifeOS while the camera app is open (it needs the memory). The photo isn't lost:
 * the picker keeps the result and hands it back here when LifeOS opens again.
 */
export async function recoverPendingPhotos(): Promise<string[]> {
  try {
    const r = await ImagePicker.getPendingResultAsync();
    if (!r || !("canceled" in r) || r.canceled) return [];
    return r.assets.map((a) => a.uri);
  } catch {
    return [];
  }
}
