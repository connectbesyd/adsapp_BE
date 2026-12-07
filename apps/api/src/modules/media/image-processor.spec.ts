import { crc32, deflateSync } from 'node:zlib';
import sharp from 'sharp';
import { ImageRejected, processImage } from './image-processor';

const photo = (width: number, height: number, options: { orientation?: number } = {}) =>
  sharp({ create: { width, height, channels: 3, background: { r: 200, g: 80, b: 40 } } })
    .jpeg()
    .withExif({
      IFD0: { Make: 'PhoneCo', Model: 'P1' },
      IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '9/1 58/1 0/1' },
    })
    .withMetadata(options.orientation ? { orientation: options.orientation } : {})
    .toBuffer();

const reason = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: unknown) => (e instanceof ImageRejected ? e.reason : `threw ${String(e)}`),
  );

/** A tiny PNG that claims a huge picture (no pixel data needed to refuse it). */
function hugePngHeader(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const t = Buffer.from(type);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])) >>> 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.alloc(10))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

describe('processImage', () => {
  it('makes three WebP sizes, upright, with no EXIF (GPS, camera) left', async () => {
    // Stored 2000 × 1500 with "rotate 90°": the real picture is 1500 × 2000.
    const input = await photo(2000, 1500, { orientation: 6 });
    const inMeta = await sharp(input).metadata();
    expect(inMeta.orientation).toBe(6);
    expect(inMeta.exif?.includes(Buffer.from('PhoneCo'))).toBe(true);
    const out = await processImage(input, 'photo');
    expect([out.width, out.height]).toEqual([1500, 2000]);
    expect(out.variants.map((v) => [v.size, v.width, v.height])).toEqual([
      ['sm', 480, 640],
      ['md', 1080, 1440],
      ['lg', 1500, 2000],
    ]);
    for (const v of out.variants) {
      const meta = await sharp(v.data).metadata();
      expect(meta.format).toBe('webp');
      expect(meta.exif).toBeUndefined();
      expect(meta.orientation).toBeUndefined();
    }
  });

  it('never enlarges a small picture', async () => {
    const out = await processImage(await photo(600, 400), 'item');
    expect(out.variants.map((v) => [v.size, v.width, v.height])).toEqual([
      ['sm', 480, 320],
      ['md', 600, 400],
      ['lg', 600, 400],
    ]);
  });

  it('crops area banners to 8:3 from the middle', async () => {
    const out = await processImage(await photo(3000, 1500), 'area_banner');
    expect(out.variants.map((v) => [v.size, v.width, v.height])).toEqual([
      ['sm', 800, 300],
      ['md', 1600, 600],
      ['lg', 2400, 900],
    ]);
  });

  it('crops logos square', async () => {
    const out = await processImage(await photo(900, 600), 'logo');
    expect(out.variants.map((v) => [v.width, v.height])).toEqual([
      [128, 128],
      [256, 256],
      [512, 512],
    ]);
  });

  it('keeps transparency (logos on PNG)', async () => {
    const png = await sharp({
      create: { width: 400, height: 400, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer();
    const out = await processImage(png, 'logo');
    expect((await sharp(out.variants[0]!.data).metadata()).hasAlpha).toBe(true);
  });

  it('refuses anything that is not a real JPEG, PNG or WebP, whatever its name', async () => {
    await expect(reason(processImage(Buffer.from('not a picture'), 'photo'))).resolves.toBe(
      'not_image',
    );
    const gif = await sharp({
      create: { width: 400, height: 400, channels: 3, background: '#fff' },
    })
      .gif()
      .toBuffer();
    await expect(reason(processImage(gif, 'photo'))).resolves.toBe('not_image');
    // A real JPEG header with the rest cut off.
    const cut = (await photo(800, 800)).subarray(0, 300);
    await expect(reason(processImage(cut, 'photo'))).resolves.toBe('not_image');
  });

  it('refuses pictures over 40 megapixels before decoding them', async () => {
    await expect(reason(processImage(hugePngHeader(8000, 6000), 'photo'))).resolves.toBe(
      'too_large',
    );
  });

  it('refuses pictures below the minimum size, unless re-processing old images', async () => {
    const tiny = await photo(200, 150);
    await expect(reason(processImage(tiny, 'photo'))).resolves.toBe('too_small');
    await expect(reason(processImage(tiny, 'photo', { checkMinSize: false }))).resolves.toBe('ok');
    // Wide enough but too short to fill 1200 × 450 after the 8:3 crop.
    await expect(reason(processImage(await photo(1600, 400), 'area_banner'))).resolves.toBe(
      'too_small',
    );
    await expect(reason(processImage(await photo(1200, 450), 'area_banner'))).resolves.toBe('ok');
  });
});
