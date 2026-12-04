import { isValidVinFormat, stripPlate, vinChecksumValid } from './vin';

export interface OcrNotices {
  plate: 'plateOcrCheck' | null;
  vin: 'vinOcrCheck' | null;
}

/**
 * New Job's stronger notice for a suspicious OCR read: a VIN read from the photo
 * that fails the check digit, or a plate read as only 7 digits (an 8-digit plate
 * may have lost one). Typed or edited values get none. Advisory, never blocking.
 */
export function ocrNotices(input: { plate: string; vin: string; autoFilled: { plate: boolean; vin: boolean } }): OcrNotices {
  const { plate, vin, autoFilled } = input;
  return {
    plate: autoFilled.plate && stripPlate(plate).length === 7 ? 'plateOcrCheck' : null,
    vin: autoFilled.vin && isValidVinFormat(vin) && !vinChecksumValid(vin) ? 'vinOcrCheck' : null,
  };
}
