import { t } from "./i18n";

/** Seconds in words, rounded as people say them: "40 s", "12 min", "2 h 10 min". */
export function duration(seconds: number): string {
  if (seconds < 55) {
    return t("{0} s", Math.max(5, Math.ceil(seconds / 5) * 5));
  }
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) {
    return t("{0} min", minutes);
  }
  const rounded = Math.round(minutes / 5) * 5;
  const rest = rounded % 60;
  return rest ? t("{0} h {1} min", Math.floor(rounded / 60), rest) : t("{0} h", rounded / 60);
}
