export function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function assertAllowedKeys(value, keys, label, required = keys) {
  if (!isRecord(value)) {
    throw new Error(`${label} must be an object.`);
  }
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) {
      throw new Error(`${label} has unexpected field '${key}'.`);
    }
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) {
      throw new Error(`${label} is missing '${key}'.`);
    }
  }
}
