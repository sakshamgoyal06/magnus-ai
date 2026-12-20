import { DateTimePickerAndroid, type DateTimePickerEvent } from "@react-native-community/datetimepicker";

/**
 * The phone's own date and time dialogs (Android). Each resolves to the picked value, or null when
 * the person backs out.
 */
function open(mode: "date" | "time", value: Date, minimumDate?: Date): Promise<Date | null> {
  return new Promise((resolve) => {
    DateTimePickerAndroid.open({
      value, mode, is24Hour: false, minimumDate,
      onChange: (e: DateTimePickerEvent, d?: Date) => resolve(e.type === "set" && d ? d : null),
    });
  });
}

export const pickDate = (initial: Date) => open("date", initial);

/** Just a time of day: the returned Date carries hours and minutes. */
export const pickTime = (initial: Date) => open("time", initial);

/** A day, then a time on it. */
export async function pickDateTime(initial: Date): Promise<Date | null> {
  const day = await open("date", initial, new Date(new Date().setHours(0, 0, 0, 0)));
  if (!day) return null;
  const time = await open("time", initial);
  if (!time) return null;
  const out = new Date(day);
  out.setHours(time.getHours(), time.getMinutes(), 0, 0);
  return out;
}

export const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
