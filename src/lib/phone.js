import { parsePhoneNumberFromString } from "libphonenumber-js";

export function parseValidPhone(value, countryCode) {
  if (typeof value !== "string" || !value.trim()) return null;
  const phone = parsePhoneNumberFromString(
    value.trim(),
    countryCode || undefined,
    { extract: false },
  );
  return phone?.isValid() ? phone : null;
}
