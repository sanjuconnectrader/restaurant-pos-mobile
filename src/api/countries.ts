import { get } from './client';

export type CountryOption = { countryCode: string; name: string; dialCode: string };
let cached: CountryOption[] | null = null;

function isCountryOption(value: unknown): value is CountryOption {
  if (!value || typeof value !== 'object') return false;
  const country = value as Partial<CountryOption>;
  return typeof country.countryCode === 'string' && /^[A-Z]{2}$/.test(country.countryCode)
    && typeof country.name === 'string' && country.name.length > 0
    && typeof country.dialCode === 'string' && /^\+\d+$/.test(country.dialCode);
}

export async function countries(): Promise<CountryOption[]> {
  if (!cached) {
    const data = await get<unknown>('/countries');
    if (!Array.isArray(data) || !data.every(isCountryOption)) throw new Error('The POS server returned an invalid country list.');
    cached = data;
  }
  return cached;
}
