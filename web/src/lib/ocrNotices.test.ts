import { describe, expect, it } from 'vitest';
import { ocrNotices } from './ocrNotices';
import en from '../locales/en.json';
import ru from '../locales/ru.json';
import he from '../locales/he.json';

describe('ocrNotices', () => {
  const ocr = { plate: true, vin: true };
  const typed = { plate: false, vin: false };
  const none = { plate: null, vin: null };

  it('flags an auto-filled VIN with a valid format and a failing check digit', () => {
    expect(ocrNotices({ plate: '', vin: '1HGCM82633A004353', autoFilled: ocr }).vin).toBe('vinOcrCheck');
  });

  it('leaves an auto-filled VIN alone when the check digit passes or the format is invalid', () => {
    expect(ocrNotices({ plate: '', vin: '1HGCM82633A004352', autoFilled: ocr }).vin).toBeNull();
    expect(ocrNotices({ plate: '', vin: '1HGCM82633A00435', autoFilled: ocr }).vin).toBeNull();
    expect(ocrNotices({ plate: '', vin: '', autoFilled: ocr }).vin).toBeNull();
  });

  it('flags an auto-filled 7-digit plate, not an 8-digit one', () => {
    expect(ocrNotices({ plate: '1234567', vin: '', autoFilled: ocr }).plate).toBe('plateOcrCheck');
    expect(ocrNotices({ plate: '12345678', vin: '', autoFilled: ocr }).plate).toBeNull();
  });

  it('gives typed values no OCR notice', () => {
    expect(ocrNotices({ plate: '1234567', vin: '1HGCM82633A004353', autoFilled: typed })).toEqual(none);
  });

  it('counts digits only, so a formatted 7-digit plate is flagged and an empty one is not', () => {
    expect(ocrNotices({ plate: '12-345-67', vin: '', autoFilled: ocr }).plate).toBe('plateOcrCheck');
    expect(ocrNotices({ plate: '', vin: '', autoFilled: ocr }).plate).toBeNull();
    expect(ocrNotices({ plate: '123456', vin: '', autoFilled: ocr }).plate).toBeNull();
  });

  it('is case-insensitive on the VIN and accepts an X check digit', () => {
    expect(ocrNotices({ plate: '', vin: '1hgcm82633a004353', autoFilled: ocr }).vin).toBe('vinOcrCheck');
    expect(ocrNotices({ plate: '', vin: '1M8GDM9AXKP000007', autoFilled: ocr }).vin).toBeNull();
  });

  it('judges plate and VIN independently by their own auto-filled flag', () => {
    const input = { plate: '1234567', vin: '1HGCM82633A004353' };
    expect(ocrNotices({ ...input, autoFilled: { plate: true, vin: false } })).toEqual({ plate: 'plateOcrCheck', vin: null });
    expect(ocrNotices({ ...input, autoFilled: { plate: false, vin: true } })).toEqual({ plate: null, vin: 'vinOcrCheck' });
  });

  // locales.test.ts proves parity; this proves the keys the helper and NewJob name exist.
  it.each([
    ['en', en],
    ['ru', ru],
    ['he', he],
  ])('every notice key resolves to copy in %s', (_name, locale) => {
    const newJob = (locale as { newJob: Record<string, unknown> }).newJob;
    for (const key of ['plateOcrCheck', 'vinOcrCheck', 'vinChecksumWarning']) {
      expect(typeof newJob[key] === 'string' && (newJob[key] as string).length > 0, key).toBe(true);
    }
  });

  it('pins the English copy from the acceptance criteria', () => {
    expect(en.newJob.vinChecksumWarning).toBe("Couldn't verify this VIN — compare it with the car");
    expect(en.newJob.vinOcrCheck).toBe("Read from the photo but couldn't be verified — compare every character with the photo");
    expect(en.newJob.plateOcrCheck).toBe('Only 7 digits read — check the plate, a digit may be missing');
  });
});
