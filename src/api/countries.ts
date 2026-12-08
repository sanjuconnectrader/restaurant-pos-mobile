import { get } from './client';

export type CountryOption = { countryCode: string; name: string; dialCode: string };
let cached: CountryOption[] | null = null;

export async function countries(): Promise<CountryOption[]> {
  if (!cached) {
    const data = await get<unknown>('/countries');
    if (!Array.isArray(data)) throw new Error('The countries response was invalid.');
    cached = data as CountryOption[];
  }
  return cached;
}
