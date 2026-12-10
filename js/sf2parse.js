/**
 * sf2lite — a dependency-free SoundFont 2 (.sf2) parser. Single-file build.
 *
 * Usage:
 *   import { parseSf2, findPreset, getSampleData } from './sf2lite.js';
 *   const sf = parseSf2(bytes);                 // ArrayBuffer or Uint8Array
 *   const voice = findPreset(sf, 0, 0).voices[0];
 *   const audio = getSampleData(sf, voice.sample); // { data: Float32Array, sampleRate, loopStart, loopEnd }
 *
 * MIT License
 */

// ============================================================================
// Generator IDs (SoundFont 2.04 spec, section 8.1.2)
// ============================================================================

export const GEN = Object.freeze({
  startAddrsOffset: 0,
  endAddrsOffset: 1,
  startloopAddrsOffset: 2,
  endloopAddrsOffset: 3,
  startAddrsCoarseOffset: 4,
  modLfoToPitch: 5,
  vibLfoToPitch: 6,
  modEnvToPitch: 7,
  initialFilterFc: 8,
  initialFilterQ: 9,
  modLfoToFilterFc: 10,
  modEnvToFilterFc: 11,
  endAddrsCoarseOffset: 12,
  modLfoToVolume: 13,
  chorusEffectsSend: 15,
  reverbEffectsSend: 16,
  pan: 17,
  delayModLFO: 21,
  freqModLFO: 22,
  delayVibLFO: 23,
  freqVibLFO: 24,
  delayModEnv: 25,
  attackModEnv: 26,
  holdModEnv: 27,
  decayModEnv: 28,
  sustainModEnv: 29,
  releaseModEnv: 30,
  keynumToModEnvHold: 31,
  keynumToModEnvDecay: 32,
  delayVolEnv: 33,
  attackVolEnv: 34,
  holdVolEnv: 35,
  decayVolEnv: 36,
  sustainVolEnv: 37,
  releaseVolEnv: 38,
  keynumToVolEnvHold: 39,
  keynumToVolEnvDecay: 40,
  instrument: 41,
  keyRange: 43,
  velRange: 44,
  startloopAddrsCoarseOffset: 45,
  keynum: 46,
  velocity: 47,
  initialAttenuation: 48,
  endloopAddrsCoarseOffset: 50,
  coarseTune: 51,
  fineTune: 52,
  sampleID: 53,
  sampleModes: 54,
  scaleTuning: 56,
  exclusiveClass: 57,
  overridingRootKey: 58,
});

/** Reverse lookup: operator ID → generator name. */
export const GEN_NAME = Object.freeze(
  Object.fromEntries(Object.entries(GEN).map(([name, id]) => [id, name])),
);

// Generators that replace the outer level's value instead of being added to it.
const ABSOLUTE_GENS = new Set([
  GEN.keyRange,
  GEN.velRange,
  GEN.instrument,
  GEN.sampleID,
  GEN.overridingRootKey,
  GEN.keynum,
  GEN.velocity,
  GEN.exclusiveClass,
  GEN.sampleModes,
]);

// ============================================================================
// Errors
// ============================================================================

/** Thrown when the input is not a valid SF2 file, or is truncated or corrupt. */
export class Sf2FormatError extends Error {
  constructor(message) {
    super(message);
    this.name = 'Sf2FormatError';
  }
}

// ============================================================================
// Binary reading helpers
// ============================================================================

// SF2 text fields are ASCII / Latin-1; the spec defines no Unicode encoding.
const latin1 = new TextDecoder('latin1');

function fourcc(view, offset) {
  return latin1.decode(new Uint8Array(view.buffer, view.byteOffset + offset, 4));
}

function readString(view, offset, length) {
  const bytes = new Uint8Array(view.buffer, view.byteOffset + offset, length);
  const end = bytes.indexOf(0);
  return latin1.decode(end === -1 ? bytes : bytes.subarray(0, end));
}

// Walks RIFF chunks in [start, end). Odd-sized chunks are followed by one pad byte.
function* walkChunks(view, start, end) {
  let offset = start;
  while (offset + 8 <= end) {
    const id = fourcc(view, offset);
    const size = view.getUint32(offset + 4, true);
    const dataStart = offset + 8;
    const dataEnd = dataStart + size;
    if (dataEnd > end) {
      throw new Sf2FormatError(`chunk "${id}" extends past the end of its container`);
    }
    yield { id, start: dataStart, end: dataEnd };
    offset = dataEnd + (size & 1);
  }
}

// Reads a chunk made of fixed-size records.
function readRecords(view, chunk, recordSize, read) {
  const length = chunk.end - chunk.start;
  if (length % recordSize !== 0) {
    throw new Sf2FormatError(`chunk "${chunk.id}" size is not a multiple of ${recordSize}`);
  }
  const records = new Array(length / recordSize);
  for (let i = 0; i < records.length; i++) {
    records[i] = read(view, chunk.start + i * recordSize);
  }
  return records;
}

// ============================================================================
// Record layouts (SF2 spec section 7)
// ============================================================================

const readPresetHeader = (v, o) => ({
  name: readString(v, o, 20),
  program: v.getUint16(o + 20, true),
  bank: v.getUint16(o + 22, true),
  bagIndex: v.getUint16(o + 24, true),
});

const readInstHeader = (v, o) => ({
  name: readString(v, o, 20),
  bagIndex: v.getUint16(o + 20, true),
});

const readBag = (v, o) => ({
  genIndex: v.getUint16(o, true),
  modIndex: v.getUint16(o + 2, true),
});

const readGenerator = (v, o) => ({
  oper: v.getUint16(o, true),
  raw: v.getUint16(o + 2, true), // unsigned: key/velocity ranges and link indices
  amount: v.getInt16(o + 2, true), // signed: most generator values
});

const readModulator = (v, o) => ({
  srcOper: v.getUint16(o, true),
  destOper: v.getUint16(o + 2, true),
  amount: v.getInt16(o + 4, true),
  amtSrcOper: v.getUint16(o + 6, true),
  transOper: v.getUint16(o + 8, true),
});

const readSampleHeader = (v, o) => ({
  name: readString(v, o, 20),
  start: v.getUint32(o + 20, true), // sample frames, from the start of the sample data
  end: v.getUint32(o + 24, true),
  startLoop: v.getUint32(o + 28, true),
  endLoop: v.getUint32(o + 32, true),
  sampleRate: v.getUint32(o + 36, true),
  originalPitch: v.getUint8(o + 40), // MIDI key of the recorded pitch
  pitchCorrection: v.getInt8(o + 41), // cents, -99..99
  sampleLink: v.getUint16(o + 42, true),
  sampleType: v.getUint16(o + 44, true),
});

// ============================================================================
// Parsing internals
// ============================================================================

const INFO_KEYS = {
  ifil: 'version',
  iver: 'romVersion',
  isng: 'soundEngine',
  INAM: 'name',
  irom: 'romName',
  ICRD: 'creationDate',
  IENG: 'engineer',
  IPRD: 'product',
  ICOP: 'copyright',
  ICMT: 'comment',
  ISFT: 'software',
};

function toArrayBuffer(input) {
  if (input instanceof ArrayBuffer) return input;
  if (ArrayBuffer.isView(input)) {
    return input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength);
  }
  throw new TypeError('parseSf2 expects an ArrayBuffer or a typed array (e.g. Uint8Array)');
}

function parseInfo(view, start, end) {
  const info = {};
  for (const chunk of walkChunks(view, start, end)) {
    const key = INFO_KEYS[chunk.id];
    if (!key) continue;
    if (chunk.id === 'ifil' || chunk.id === 'iver') {
      info[key] = {
        major: view.getUint16(chunk.start, true),
        minor: view.getUint16(chunk.start + 2, true),
      };
    } else {
      info[key] = readString(view, chunk.start, chunk.end - chunk.start);
    }
  }
  return info;
}

// Zones owned by a preset or instrument: bags in [first, last).
function readZones(bags, mods, gens, first, last, owner) {
  if (first > last || last > bags.length - 1) {
    throw new Sf2FormatError(`${owner} bag range [${first}, ${last}) is out of bounds`);
  }
  const zones = [];
  for (let i = first; i < last; i++) {
    const genStart = bags[i].genIndex;
    const genEnd = bags[i + 1].genIndex;
    const modStart = bags[i].modIndex;
    const modEnd = bags[i + 1].modIndex;
    if (genStart > genEnd || genEnd > gens.length || modStart > modEnd || modEnd > mods.length) {
      throw new Sf2FormatError(`${owner} zone ${i} points outside its generator or modulator list`);
    }

    const zone = { generators: {}, terminal: null, modulators: mods.slice(modStart, modEnd) };
    for (let g = genStart; g < genEnd; g++) {
      const gen = gens[g];
      if (gen.oper === GEN.instrument || gen.oper === GEN.sampleID) {
        zone.terminal = { oper: gen.oper, index: gen.raw };
      } else {
        zone.generators[gen.oper] = gen;
      }
    }
    zones.push(zone);
  }
  return zones;
}

// The first zone with no terminal link is the global zone.
function splitGlobal(zones) {
  if (zones.length > 0 && zones[0].terminal === null) {
    return { global: zones[0], zones: zones.slice(1) };
  }
  return { global: null, zones };
}

const FULL_RANGE = { lo: 0, hi: 127 };

// Key or velocity range from the given levels; later levels override earlier ones.
function rangeFrom(levels, oper) {
  let range = FULL_RANGE;
  for (const level of levels) {
    const gen = level?.generators[oper];
    if (gen) range = { lo: gen.raw & 0xff, hi: (gen.raw >> 8) & 0xff };
  }
  return range;
}

function intersect(a, b) {
  const lo = Math.max(a.lo, b.lo);
  const hi = Math.min(a.hi, b.hi);
  return lo <= hi ? { lo, hi } : null;
}

// Combines generator values across levels into an object keyed by name.
function mergeGenerators(levels) {
  const values = {};
  for (const level of levels) {
    if (!level) continue;
    for (const [oper, gen] of Object.entries(level.generators)) {
      const id = Number(oper);
      if (id === GEN.keyRange || id === GEN.velRange) continue;
      const name = GEN_NAME[id];
      if (!name) continue; // reserved or unknown generator
      values[name] = ABSOLUTE_GENS.has(id)
        ? gen.amount
        : (values[name] ?? 0) + gen.amount;
    }
  }
  return values;
}

// Links preset → instrument → sample and returns flat lists of playable voices.
function resolvePresets(tables, sampleHeaders) {
  const { phdr, pbag, pmod, pgen, inst, ibag, imod, igen } = tables;
  const instrumentCount = inst.length - 1;
  const presets = [];

  for (let p = 0; p < phdr.length - 1; p++) {
    const header = phdr[p];
    const presetZones = splitGlobal(
      readZones(pbag, pmod, pgen, header.bagIndex, phdr[p + 1].bagIndex, 'preset'),
    );
    const voices = [];

    for (const presetZone of presetZones.zones) {
      if (presetZone.terminal?.oper !== GEN.instrument) continue;
      const instIndex = presetZone.terminal.index;
      if (instIndex >= instrumentCount) {
        throw new Sf2FormatError(`preset "${header.name}" refers to missing instrument ${instIndex}`);
      }

      const instrument = inst[instIndex];
      const instrumentZones = splitGlobal(
        readZones(ibag, imod, igen, instrument.bagIndex, inst[instIndex + 1].bagIndex, 'instrument'),
      );

      for (const instZone of instrumentZones.zones) {
        if (instZone.terminal?.oper !== GEN.sampleID) continue;
        const sampleIndex = instZone.terminal.index;
        if (sampleIndex >= sampleHeaders.length) {
          throw new Sf2FormatError(`instrument "${instrument.name}" refers to missing sample ${sampleIndex}`);
        }

        const presetLevels = [presetZones.global, presetZone];
        const instLevels = [instrumentZones.global, instZone];
        const keyRange = intersect(rangeFrom(presetLevels, GEN.keyRange), rangeFrom(instLevels, GEN.keyRange));
        const velRange = intersect(rangeFrom(presetLevels, GEN.velRange), rangeFrom(instLevels, GEN.velRange));
        if (!keyRange || !velRange) continue;

        const generators = mergeGenerators([
          presetZones.global,
          presetZone,
          instrumentZones.global,
          instZone,
        ]);
        const sample = sampleHeaders[sampleIndex];

        voices.push({
          instrument: instrument.name,
          keyRange,
          velRange,
          generators,
          // overridingRootKey (0..127) wins; -1 or absent means "use the sample's recorded pitch"
          rootKey: generators.overridingRootKey >= 0 ? generators.overridingRootKey : sample.originalPitch,
          sample,
        });
      }
    }

    presets.push({ name: header.name, bank: header.bank, program: header.program, voices });
  }
  return presets;
}

function parseBuffer(buffer) {
  if (buffer.byteLength < 12) {
    throw new Sf2FormatError('file is too short to be an SF2');
  }
  const view = new DataView(buffer);
  if (fourcc(view, 0) !== 'RIFF' || fourcc(view, 8) !== 'sfbk') {
    throw new Sf2FormatError('not an SF2 file (expected a RIFF container of type "sfbk")');
  }
  const riffEnd = Math.min(8 + view.getUint32(4, true), buffer.byteLength);

  let info = {};
  let smpl = null;
  const pdta = new Map();

  for (const top of walkChunks(view, 12, riffEnd)) {
    if (top.id !== 'LIST') continue;
    const type = fourcc(view, top.start);
    if (type === 'INFO') {
      info = parseInfo(view, top.start + 4, top.end);
      continue;
    }
    for (const chunk of walkChunks(view, top.start + 4, top.end)) {
      if (type === 'sdta' && chunk.id === 'smpl') smpl = chunk;
      else if (type === 'pdta') pdta.set(chunk.id, chunk);
    }
  }

  if (!smpl) throw new Sf2FormatError('missing sample data (sdta/smpl chunk)');
  for (const id of ['phdr', 'pbag', 'pmod', 'pgen', 'inst', 'ibag', 'imod', 'igen', 'shdr']) {
    if (!pdta.has(id)) throw new Sf2FormatError(`missing ${id} chunk`);
  }

  // 16-bit little-endian PCM, copied so Int16Array gets an aligned buffer.
  const sampleBytes = (smpl.end - smpl.start) & ~1;
  const samples = new Int16Array(buffer.slice(smpl.start, smpl.start + sampleBytes));

  const read = (id, size, reader) => readRecords(view, pdta.get(id), size, reader);
  const tables = {
    phdr: read('phdr', 38, readPresetHeader),
    pbag: read('pbag', 4, readBag),
    pmod: read('pmod', 10, readModulator),
    pgen: read('pgen', 4, readGenerator),
    inst: read('inst', 22, readInstHeader),
    ibag: read('ibag', 4, readBag),
    imod: read('imod', 10, readModulator),
    igen: read('igen', 4, readGenerator),
    shdr: read('shdr', 46, readSampleHeader),
  };
  // Each list ends with a terminal record (EOP / EOI / EOS).
  for (const [id, list] of Object.entries(tables)) {
    if (list.length === 0) throw new Sf2FormatError(`${id} is empty (missing terminal record)`);
  }

  const sampleHeaders = tables.shdr.slice(0, -1).map((header, index) => ({ ...header, index }));

  return {
    info,
    samples,
    sampleHeaders,
    instruments: tables.inst.slice(0, -1).map((instrument) => instrument.name),
    presets: resolvePresets(tables, sampleHeaders),
  };
}

// ============================================================================
// Public API
// ============================================================================

/**
 * Parses an SF2 file.
 * @param {ArrayBuffer | Uint8Array} input  The whole .sf2 file.
 * @returns {{
 *   info: object,
 *   samples: Int16Array,
 *   sampleHeaders: object[],
 *   instruments: string[],
 *   presets: { name: string, bank: number, program: number, voices: object[] }[],
 * }}
 */
export function parseSf2(input) {
  const buffer = toArrayBuffer(input);
  try {
    return parseBuffer(buffer);
  } catch (err) {
    // DataView and typed-array reads throw RangeError when the file is cut short.
    if (err instanceof RangeError) {
      throw new Sf2FormatError('SF2 data is truncated or corrupt');
    }
    throw err;
  }
}

/** Finds a preset by bank and program number (the MIDI bank/program pair). */
export function findPreset(sf, bank, program) {
  return sf.presets.find((preset) => preset.bank === bank && preset.program === program);
}

/**
 * Converts one sample to floating-point audio (-1..1) for Web Audio or DSP code.
 * Loop points are relative to the start of the returned data.
 * @param {object} sf      Result of parseSf2().
 * @param {object} sample  A sample header (for example voice.sample).
 */
export function getSampleData(sf, sample) {
  const { start, end } = sample;
  if (start > end || end > sf.samples.length) {
    throw new Sf2FormatError(`sample "${sample.name}" points outside the sample data`);
  }
  const data = new Float32Array(end - start);
  for (let i = 0; i < data.length; i++) {
    data[i] = sf.samples[start + i] / 32768;
  }
  return {
    name: sample.name,
    sampleRate: sample.sampleRate,
    data,
    loopStart: sample.startLoop - start,
    loopEnd: sample.endLoop - start,
  };
}
