import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildReadInput, extractReadAnswer, handleOcr, normalizePlate, normalizeVin, parseDetectObjects, parseOcrAnswer } from './ocr';
import { isPhotoKind } from './upload';
import app from './index';

describe('normalizePlate — Israeli 8-digit format', () => {
  it('accepts old 7-digit plates (12-345-67), preferring an 8-digit run', () => {
    expect(normalizePlate('12-345-67')).toBe('1234567');
    expect(normalizePlate('1234567')).toBe('1234567');
    expect(normalizePlate('1234567 / 12345678')).toBe('12345678');
  });

  it('accepts every printed grouping, returning bare digits', () => {
    expect(normalizePlate('12345678')).toBe('12345678');
    expect(normalizePlate('123-45-678')).toBe('12345678');
    expect(normalizePlate('123 45 678')).toBe('12345678');
  });

  it('reads the real plate observed in production', () => {
    expect(normalizePlate('817-07-504')).toBe('81707504');
  });

  /*
   * The printed spelling is what the model is now ASKED for. The prompt used to
   * ban separators and name the digit count, and both cost reads — it padded
   * ('816878404') or dropped a digit ('8174804'). Asking for the plate as
   * printed returned '816-78-404' on every run of the same photo. This pins the
   * shape the prompt and the parser now agree on; break it and the model is
   * transcribing into a format nothing here accepts.
   */
  it('accepts the printed spelling the prompt now asks the model for', () => {
    expect(normalizePlate('816-78-404')).toBe('81678404');
    expect(parseOcrAnswer('816-78-404', 'plate')).toEqual({ text: '81678404', reason: null });
  });

  /*
   * Observed in production, and it cost a read. An Israeli plate is printed
   * with raised dots; the prompt asks for the plate as printed; so the model
   * answered '344·48·104' — a correct read, rejected because U+00B7 was
   * missing from the separator class. The worker was told the photo could not
   * be read, and retook a photo that was never the problem.
   */
  it('joins the middle dot Israeli plates are actually printed with', () => {
    expect(normalizePlate('344·48·104')).toBe('34448104');
    expect(normalizePlate('816·78·404')).toBe('81678404');
    expect(parseOcrAnswer('344·48·104', 'plate')).toEqual({ text: '34448104', reason: null });
  });

  it('lets prose break the run, so the middle dot cannot swallow a year', () => {
    expect(normalizePlate('344·48·104 on a 2019 Toyota')).toBe('34448104');
    // Welding two bare numbers across punctuation is old behaviour the middle
    // dot inherits from the space, dot and hyphen; the length check catches it.
    expect(normalizePlate('344·48·104 · 2019')).toBeNull();
    expect(normalizePlate('12 · 34')).toBeNull();
  });

  it('strips chatty preambles', () => {
    expect(normalizePlate('The plate is 12345678')).toBe('12345678');
    expect(normalizePlate('I can read the plate: 12345678')).toBe('12345678');
  });

  it('does not merge unrelated numbers into one plate', () => {
    // The year must not be glued onto the plate digits.
    expect(normalizePlate('123-45-678 on a 2019 Toyota')).toBe('12345678');
  });

  it('rejects prose with no plausible plate', () => {
    expect(normalizePlate('No plate visible')).toBeNull();
    expect(normalizePlate('UNREADABLE')).toBeNull();
    expect(normalizePlate('')).toBeNull();
  });

  it('rejects partial reads — only a full 8 digits counts', () => {
    expect(normalizePlate('123')).toBeNull();
    expect(normalizePlate('123456')).toBeNull(); // too short
    expect(normalizePlate('123456789012')).toBeNull(); // too long
  });

  it('repairs letter/digit confusions inside numeric tokens only', () => {
    // I->1 and O->0 inside a mostly-numeric token.
    expect(normalizePlate('I2345678')).toBe('12345678');
    expect(normalizePlate('I234567O')).toBe('12345670');
    // ...but prose is never mangled into digits.
    expect(normalizePlate('No plate visible in image')).toBeNull();
  });
});

describe('normalizeVin', () => {
  const VIN = '1HGCM82633A004352';

  it('accepts a bare 17-character VIN', () => {
    expect(normalizeVin(VIN)).toBe(VIN);
  });

  it('normalises lowercase, spaces and hyphens', () => {
    expect(normalizeVin('1hgcm82633a004352')).toBe(VIN);
    expect(normalizeVin('1HGCM 82633 A004352')).toBe(VIN);
    expect(normalizeVin('1HGCM-82633-A004352')).toBe(VIN);
  });

  it('extracts a VIN out of a model explanation', () => {
    expect(normalizeVin(`The VIN in the photo is ${VIN}.`)).toBe(VIN);
  });

  it('maps I/O/Q onto digits — they are never valid in a VIN', () => {
    expect(normalizeVin('IHGCM82633A0O4352')).toBe('1HGCM82633A004352');
  });

  it('rejects wrong lengths and prose', () => {
    expect(normalizeVin('1HGCM82633A00435')).toBeNull(); // 16
    expect(normalizeVin('I can see a car but no VIN sticker')).toBeNull();
    expect(normalizeVin('')).toBeNull();
  });

  it('does not "correct" S/5 or B/8, which are both legal in a VIN', () => {
    expect(normalizeVin('SBGCM82633A004352')).toBe('SBGCM82633A004352');
  });
});

describe('parseOcrAnswer', () => {
  it('returns a normalised plate', () => {
    expect(parseOcrAnswer('123-45-678', 'plate')).toEqual({ text: '12345678', reason: null });
  });

  it('recovers a value the model prefixed with UNREADABLE', () => {
    // Observed in production before the prompt was changed.
    expect(parseOcrAnswer('UNREADABLE 817-07-504', 'plate')).toEqual({
      text: '81707504',
      reason: null,
    });
  });

  it('falls back to the generic reason when nothing usable is read', () => {
    expect(parseOcrAnswer('UNREADABLE blurry', 'plate')).toEqual({ text: null, reason: 'not_in_frame' });
    expect(parseOcrAnswer('No plate visible', 'plate')).toEqual({ text: null, reason: 'not_in_frame' });
    expect(parseOcrAnswer('', 'vin')).toEqual({ text: null, reason: 'not_in_frame' });
  });
});

describe('parseDetectObjects', () => {
  const box = (x_min: number, y_min: number, x_max: number, y_max: number) => ({ x_min, y_min, x_max, y_max });

  it('returns a valid box using the documented field names', () => {
    expect(parseDetectObjects([box(0.4, 0.5, 0.7, 0.6)])).toEqual({ x0: 0.4, y0: 0.5, x1: 0.7, y1: 0.6 });
  });

  it('picks the largest of multiple detected objects', () => {
    const best = parseDetectObjects([box(0.1, 0.1, 0.2, 0.2), box(0.4, 0.5, 0.7, 0.6)]);
    expect(best).toEqual({ x0: 0.4, y0: 0.5, x1: 0.7, y1: 0.6 });
  });

  it('normalises corners given in reverse order', () => {
    expect(parseDetectObjects([box(0.7, 0.6, 0.4, 0.5)])).toEqual({ x0: 0.4, y0: 0.5, x1: 0.7, y1: 0.6 });
  });

  it('passes pixel-space boxes through untouched', () => {
    expect(parseDetectObjects([box(400, 500, 700, 560)])).toEqual({ x0: 400, y0: 500, x1: 700, y1: 560 });
  });

  it('rejects zero-size, negative and out-of-frame boxes', () => {
    expect(parseDetectObjects([box(0.5, 0.5, 0.5, 0.5)])).toBeNull();
    expect(parseDetectObjects([box(0.7, 0.7, 0.7, 0.4)])).toBeNull();
    expect(parseDetectObjects([box(-0.1, 0.1, 0.3, 0.3)])).toBeNull();
  });

  it('rejects a full-frame normalised box as uninformative', () => {
    expect(parseDetectObjects([box(0, 0, 1, 1)])).toBeNull();
  });

  it('handles no objects, empty arrays and junk', () => {
    expect(parseDetectObjects(null)).toBeNull();
    expect(parseDetectObjects(undefined)).toBeNull();
    expect(parseDetectObjects([])).toBeNull();
    expect(parseDetectObjects([{ foo: 1 }])).toBeNull();
    expect(parseDetectObjects([{ x_min: 'a', y_min: 0, x_max: 1, y_max: 1 }])).toBeNull();
    expect(parseDetectObjects([box(NaN, 0, 1, 1)])).toBeNull();
  });
});

/* -------------------------------------------------------------- photo kinds */

describe('isPhotoKind', () => {
  it('accepts exactly the slots migration 0039 allows', () => {
    for (const kind of ['plate', 'vin', 'extra_1', 'extra_2', 'extra_3', 'extra_4', 'extra_5', 'video']) {
      expect(isPhotoKind(kind)).toBe(true);
    }
  });

  /*
   * `kind` is interpolated into the R2 object key, so this is the boundary that
   * decides which paths can be written and read. A regex would have let the
   * first three through.
   */
  it('rejects out-of-range slots, traversal and non-strings', () => {
    for (const bad of [
      'extra_0',
      'extra_6',
      'extra_10',
      '../plate',
      'plate/../../secret',
      'PLATE',
      'plate ',
      '',
      null,
      undefined,
      3,
      ['plate'],
    ]) {
      expect(isPhotoKind(bad)).toBe(false);
    }
  });
});

/* ------------------------------------------------------------ error mapping */

describe('unauthenticated requests', () => {
  const env = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon',
  } as unknown as Parameters<typeof app.request>[2];

  /*
   * Regression: these all used to come back 500 "Internal error", because
   * onError matched a message string the jwk middleware never emits. A worker
   * whose session expired saw an outage instead of "sign in again", and real
   * server faults were indistinguishable from routine auth failures.
   */
  it.each([
    ['POST', '/upload?jobId=x&kind=plate'],
    ['POST', '/ocr'],
    ['GET', '/photo/abc/plate'],
    ['POST', '/invite'],
  ])('%s %s answers 401, not 500', async (method, path) => {
    const res = await app.request(path, { method }, env);
    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({ error: 'Unauthorized' });
  });

  it('leaves the unauthenticated health check alone', async () => {
    const res = await app.request('/health', {}, env);
    expect(res.status).toBe(200);
  });
});

describe('buildReadInput — read request per model family', () => {
  const uri = 'data:image/jpeg;base64,AAAA';

  // OCR_MODEL rollback must send exactly the request Moondream was tuned on, key order included.
  it.each(['@cf/moondream/moondream3.1-9B-A2B', '@cf/moondream/moondream2'])('%s gets the Moondream query shape', (model) => {
    expect(JSON.stringify(buildReadInput(model, 'Read it.', uri))).toBe(
      JSON.stringify({
        task: 'query',
        image: uri,
        question: 'Read it.',
        reasoning: false,
        temperature: 0,
        max_tokens: 64,
        stream: false,
      }),
    );
  });

  it('gives any other model the chat messages shape with the same prompt and image', () => {
    expect(buildReadInput('@cf/meta/llama-4-scout-17b-16e-instruct', 'Read it.', uri)).toEqual({
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Read it.' },
            { type: 'image_url', image_url: { url: uri } },
          ],
        },
      ],
      max_tokens: 64,
      temperature: 0,
    });
  });
});

describe('extractReadAnswer — answer string from each response shape', () => {
  it('reads Moondream `answer`, chat `response` and OpenAI-style choices', () => {
    expect(extractReadAnswer({ answer: '12-345-67' })).toBe('12-345-67');
    expect(extractReadAnswer({ response: '817-07-504' })).toBe('817-07-504');
    expect(extractReadAnswer({ choices: [{ message: { content: 'WVWZZZ1JZXW000001' } }] })).toBe('WVWZZZ1JZXW000001');
  });

  it('keeps an empty string answer (unreadable, not unknown shape)', () => {
    expect(extractReadAnswer({ answer: '' })).toBe('');
  });

  it('returns null for missing or non-string answers', () => {
    expect(extractReadAnswer({})).toBeNull();
    expect(extractReadAnswer(null)).toBeNull();
    expect(extractReadAnswer('text')).toBeNull();
    expect(extractReadAnswer({ response: { plate: '1234567' } })).toBeNull();
    expect(extractReadAnswer({ answer: 42 })).toBeNull();
    expect(extractReadAnswer({ choices: [] })).toBeNull();
    expect(extractReadAnswer({ choices: [{ message: { content: ['x'] } }] })).toBeNull();
    expect(extractReadAnswer({ choices: 'x' })).toBeNull();
  });
});

/* ------------------------------------------------- handler: model routing */

const SCOUT = '@cf/meta/llama-4-scout-17b-16e-instruct';
const MOONDREAM = '@cf/moondream/moondream3.1-9B-A2B';

describe('handleOcr — read model, response shapes and logging', () => {
  let aiRun: ReturnType<typeof vi.fn>;
  let logSpy: ReturnType<typeof vi.spyOn>;
  let errSpy: ReturnType<typeof vi.spyOn>;
  let role: string;

  beforeEach(() => {
    role = 'worker';
    aiRun = vi.fn(async () => ({ result: { response: '' } }));
    vi.stubGlobal('fetch', vi.fn(async () => Response.json([{ id: 'u1', role }])));
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function call(body: Record<string, unknown>, env: Record<string, unknown> = {}) {
    const ctx = {
      env: {
        SUPABASE_URL: 'https://sb.test',
        SUPABASE_ANON_KEY: 'anon',
        OCR_LIMITER: { limit: async () => ({ success: true }) },
        AI: { run: aiRun },
        ...env,
      },
      get: () => ({ sub: 'user-1' }),
      req: {
        header: (k: string) => (k === 'Authorization' ? 'Bearer x' : undefined),
        json: async () => body,
      },
      json: (data: unknown, status = 200) => ({ data, status }),
    };
    return handleOcr(ctx as never) as unknown as Promise<{ data: Record<string, unknown>; status: number }>;
  }

  /** Every console.log/error argument, serialised, for "no plate/VIN in logs" checks. */
  const logged = () => JSON.stringify([...logSpy.mock.calls, ...errSpy.mock.calls]);

  it.each([{}, { OCR_MODEL: '' }])('reads with Scout and the chat shape by default (env %j)', async (env) => {
    await call({ image: 'AAAA', kind: 'plate' }, env);
    expect(aiRun).toHaveBeenCalledTimes(1);
    const [model, input] = aiRun.mock.calls[0] as [string, Record<string, unknown>];
    expect(model).toBe(SCOUT);
    expect(Object.keys(input)).toEqual(['messages', 'max_tokens', 'temperature']);
    expect(JSON.stringify(input)).toContain('data:image/jpeg;base64,AAAA');
  });

  it('sends the exact Moondream query shape when OCR_MODEL rolls back to Moondream', async () => {
    await call({ image: 'AAAA', kind: 'vin', mimeType: 'image/png' }, { OCR_MODEL: MOONDREAM });
    const [model, input] = aiRun.mock.calls[0] as [string, Record<string, unknown>];
    expect(model).toBe(MOONDREAM);
    expect(typeof input.question === 'string' && input.question.length > 0).toBe(true);
    expect(JSON.stringify(input)).toBe(
      JSON.stringify({
        task: 'query',
        image: 'data:image/png;base64,AAAA',
        question: input.question,
        reasoning: false,
        temperature: 0,
        max_tokens: 64,
        stream: false,
      }),
    );
  });

  it('sends the same prompt to Scout as to Moondream', async () => {
    await call({ image: 'AAAA', kind: 'plate' }, { OCR_MODEL: MOONDREAM });
    await call({ image: 'AAAA', kind: 'plate' });
    const question = (aiRun.mock.calls[0][1] as { question: string }).question;
    const chat = aiRun.mock.calls[1][1] as { messages: { content: { type: string; text?: string }[] }[] };
    expect(chat.messages[0].content[0]).toEqual({ type: 'text', text: question });
  });

  it('still detects with Moondream whatever the read model is', async () => {
    aiRun.mockResolvedValue({ result: { objects: [] } });
    await call({ image: 'AAAA', kind: 'plate', task: 'detect' }, { OCR_MODEL: SCOUT });
    expect(aiRun.mock.calls[0][0]).toBe(MOONDREAM);
    expect((aiRun.mock.calls[0][1] as { task: string }).task).toBe('detect');
  });

  it.each([
    ['wrapped chat response', { result: { response: '817-07-504' } }],
    ['unwrapped chat response', { response: '817-07-504' }],
    ['OpenAI-style choices', { result: { choices: [{ message: { content: '817-07-504' } }] } }],
    ['Moondream answer', { result: { answer: '817-07-504' } }],
  ])('reads the plate from a %s, logging the model but never the plate', async (_name, response) => {
    aiRun.mockResolvedValue(response);
    const res = await call({ image: 'AAAA', kind: 'plate' });
    expect(res).toEqual({ status: 200, data: { text: '81707504', reason: null } });
    const readLine = logSpy.mock.calls.find((args: unknown[]) => args[0] === 'OCR read');
    expect(readLine).toContain(SCOUT);
    expect(logged()).not.toContain('81707504');
    expect(logged()).not.toContain('817-07-504');
    expect(errSpy).not.toHaveBeenCalled();
  });

  it('never logs the VIN on a good read', async () => {
    aiRun.mockResolvedValue({ result: { response: '1HGCM82633A004352' } });
    const res = await call({ image: 'AAAA', kind: 'vin' });
    expect(res.data.text).toBe('1HGCM82633A004352');
    expect(logged()).not.toContain('1HGCM82633A004352');
  });

  // AC-13: unknown shape -> keys logged (never values), normal unreadable outcome, not a 500.
  it.each([
    ['unknown key', { result: { text: '81707504' } }, 'text'],
    ['non-string response', { result: { response: { plate: '81707504' } } }, 'response'],
    ['empty object', {}, ''],
  ])('resolves a %s to the unreadable outcome and logs keys only', async (_name, response, keys) => {
    aiRun.mockResolvedValue(response);
    const res = await call({ image: 'AAAA', kind: 'plate' });
    expect(res).toEqual({ status: 200, data: parseOcrAnswer('', 'plate') });
    expect(res.data.text).toBeNull();
    expect(errSpy).toHaveBeenCalledWith('OCR read: no answer field', SCOUT, keys);
    expect(logged()).not.toContain('81707504');
  });

  it('treats a null model result as unreadable, not a crash', async () => {
    aiRun.mockResolvedValue(null);
    const res = await call({ image: 'AAAA', kind: 'vin' });
    expect(res).toEqual({ status: 200, data: parseOcrAnswer('', 'vin') });
    expect(errSpy).toHaveBeenCalledWith('OCR read: no answer field', SCOUT, 'object');
  });

  it('answers 502 ocr_unavailable when the model call throws', async () => {
    aiRun.mockRejectedValue(new Error('upstream'));
    const res = await call({ image: 'AAAA', kind: 'plate' });
    expect(res).toEqual({ status: 502, data: { error: 'ocr_unavailable' } });
  });

  it('refuses a read-only role before spending a model call', async () => {
    role = 'carasso';
    const res = await call({ image: 'AAAA', kind: 'plate' });
    expect(res.status).toBe(403);
    expect(aiRun).not.toHaveBeenCalled();
  });
});
