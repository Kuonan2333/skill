#!/usr/bin/env node
'use strict';

/**
 * 零依赖本地视频元数据探测脚本（供 seedance-video-replica Skill 使用）
 * 功能：
 * 1. 优先尝试 ffprobe（若系统已安装）
 * 2. 无 ffprobe 时，流式跳跃解析 MP4/MOV/M4V 的 moov 盒或 WebM/MKV 的 EBML 头部（不加载整文件进内存）
 * 3. 输出视频时长、分辨率、朝向、音轨情况及推荐的 read_file 分片读取窗口 JSON
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

function gcd(a, b) {
  a = Math.abs(Math.round(a));
  b = Math.abs(Math.round(b));
  while (b) {
    const t = b;
    b = a % b;
    a = t;
  }
  return a || 1;
}

function formatAspectRatio(w, h) {
  if (!w || !h) return null;
  const d = gcd(w, h);
  return `${Math.round(w / d)}:${Math.round(h / d)}`;
}

function getOrientation(w, h) {
  if (!w || !h) return null;
  if (w > h) return 'landscape';
  if (h > w) return 'portrait';
  return 'square';
}

function buildSuggestedWindows(durationMs, hasAudio) {
  if (!durationMs || durationMs <= 0) return [];

  const contentLayers = hasAudio === false
    ? ['frames']
    : ['frames', 'audio', 'transcript'];

  // 超短视频 <= 20s：一次高清 2 FPS 直读
  if (durationMs <= 20000) {
    return [{
      StartTime: 0,
      EndTime: durationMs,
      FPS: 2,
      MediaResolution: 'high',
      ContentLayers: contentLayers,
    }];
  }

  // 20s ~ 90s：按 35s 分片，1.5~2 FPS，重叠 1000ms
  // > 90s：按 50s 分片，1.5 FPS（>5分钟用 1 FPS），重叠 1000ms
  let chunkMs = 35000;
  let fps = 2;
  if (durationMs > 300000) {
    chunkMs = 60000;
    fps = 1;
  } else if (durationMs > 90000) {
    chunkMs = 50000;
    fps = 1.5;
  }

  const overlapMs = 1000;
  const windows = [];
  let start = 0;

  while (start < durationMs) {
    const end = Math.min(start + chunkMs, durationMs);
    windows.push({
      StartTime: start,
      EndTime: end,
      FPS: fps,
      MediaResolution: 'medium',
      ContentLayers: contentLayers,
    });
    if (end >= durationMs) break;
    start = Math.max(0, end - overlapMs);
  }

  return windows;
}

function tryFfprobe(filePath) {
  try {
    const out = execFileSync(
      'ffprobe',
      [
        '-v', 'quiet',
        '-print_format', 'json',
        '-show_format',
        '-show_streams',
        filePath,
      ],
      { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] }
    );
    const data = JSON.parse(out);
    const streams = Array.isArray(data.streams) ? data.streams : [];
    const videoStream = streams.find((s) => s.codec_type === 'video');
    const audioStream = streams.find((s) => s.codec_type === 'audio');

    let durationSec = data.format && data.format.duration ? parseFloat(data.format.duration) : null;
    if ((!durationSec || Number.isNaN(durationSec)) && videoStream && videoStream.duration) {
      durationSec = parseFloat(videoStream.duration);
    }

    let width = videoStream ? Number(videoStream.width) || null : null;
    let height = videoStream ? Number(videoStream.height) || null : null;

    // 处理旋转元数据
    let rotation = 0;
    if (videoStream && videoStream.tags && videoStream.tags.rotate) {
      rotation = Math.abs(parseInt(videoStream.tags.rotate, 10)) % 360;
    } else if (videoStream && Array.isArray(videoStream.side_data_list)) {
      const rotData = videoStream.side_data_list.find((d) => typeof d.rotation === 'number');
      if (rotData) rotation = Math.abs(Math.round(rotData.rotation)) % 360;
    }
    if ((rotation === 90 || rotation === 270) && width && height) {
      [width, height] = [height, width];
    }

    let fps = null;
    const rawRate = videoStream && (videoStream.avg_frame_rate || videoStream.r_frame_rate);
    if (rawRate && rawRate.includes('/')) {
      const [num, den] = rawRate.split('/').map(Number);
      if (num > 0 && den > 0) fps = Number((num / den).toFixed(3));
    }

    return {
      probeMethod: 'ffprobe',
      durationMs: durationSec && !Number.isNaN(durationSec) ? Math.round(durationSec * 1000) : null,
      width,
      height,
      fps,
      hasAudio: Boolean(audioStream),
    };
  } catch {
    return null;
  }
}

function readUInt64BEAsNumber(buf, offset) {
  const high = buf.readUInt32BE(offset);
  const low = buf.readUInt32BE(offset + 4);
  return high * 4294967296 + low;
}

function parseMp4File(filePath, fileSize) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const headerBuf = Buffer.alloc(16);
    let offset = 0;
    let moovBuf = null;

    while (offset + 8 <= fileSize) {
      const bytesRead = fs.readSync(fd, headerBuf, 0, Math.min(16, fileSize - offset), offset);
      if (bytesRead < 8) break;

      let boxSize = headerBuf.readUInt32BE(0);
      const boxType = headerBuf.toString('ascii', 4, 8);
      let headerLen = 8;

      if (boxSize === 1) {
        if (bytesRead < 16) break;
        boxSize = readUInt64BEAsNumber(headerBuf, 8);
        headerLen = 16;
      } else if (boxSize === 0) {
        boxSize = fileSize - offset;
      }

      if (boxSize < headerLen || offset + boxSize > fileSize + 1) break;

      if (boxType === 'moov') {
        const payloadSize = boxSize - headerLen;
        // 保护上限 64MB
        if (payloadSize > 0 && payloadSize <= 64 * 1024 * 1024) {
          moovBuf = Buffer.alloc(payloadSize);
          fs.readSync(fd, moovBuf, 0, payloadSize, offset + headerLen);
        }
        break;
      }

      offset += boxSize;
    }

    if (!moovBuf) return null;

    let movieDurationMs = null;
    let width = null;
    let height = null;
    let fps = null;
    let hasAudio = false;

    function iterateBoxes(buf, start, end, onBox) {
      let pos = start;
      while (pos + 8 <= end) {
        let size = buf.readUInt32BE(pos);
        const type = buf.toString('ascii', pos + 4, pos + 8);
        let hLen = 8;
        if (size === 1) {
          if (pos + 16 > end) break;
          size = readUInt64BEAsNumber(buf, pos + 8);
          hLen = 16;
        } else if (size === 0) {
          size = end - pos;
        }
        if (size < hLen || pos + size > end) break;
        onBox(type, pos + hLen, pos + size);
        pos += size;
      }
    }

    iterateBoxes(moovBuf, 0, moovBuf.length, (type, pStart, pEnd) => {
      if (type === 'mvhd' && pEnd - pStart >= 24) {
        const version = moovBuf.readUInt8(pStart);
        let timescale = 0;
        let duration = 0;
        if (version === 1 && pEnd - pStart >= 32) {
          timescale = moovBuf.readUInt32BE(pStart + 20);
          duration = readUInt64BEAsNumber(moovBuf, pStart + 24);
        } else if (version === 0) {
          timescale = moovBuf.readUInt32BE(pStart + 12);
          duration = moovBuf.readUInt32BE(pStart + 16);
        }
        if (timescale > 0 && duration > 0) {
          movieDurationMs = Math.round((duration / timescale) * 1000);
        }
      } else if (type === 'trak') {
        let handlerType = null;
        let tkW = null;
        let tkH = null;
        let isRotated90 = false;
        let mediaTimescale = null;
        let mediaDuration = null;
        let totalSamples = 0;

        iterateBoxes(moovBuf, pStart, pEnd, (tType, tStart, tEnd) => {
          if (tType === 'tkhd' && tEnd - tStart >= 84) {
            const version = moovBuf.readUInt8(tStart);
            const matrixOffset = version === 1 ? tStart + 52 : tStart + 40;
            const dimOffset = version === 1 ? tStart + 88 : tStart + 76;
            if (dimOffset + 8 <= tEnd) {
              // 旋转矩阵：matrix[0..8] 为 3x3 fixed point
              const a = moovBuf.readInt32BE(matrixOffset) / 65536;
              const b = moovBuf.readInt32BE(matrixOffset + 4) / 65536;
              const c = moovBuf.readInt32BE(matrixOffset + 12) / 65536;
              const d = moovBuf.readInt32BE(matrixOffset + 16) / 65536;
              if (Math.abs(a) < 0.01 && Math.abs(d) < 0.01 && Math.abs(b) > 0.5 && Math.abs(c) > 0.5) {
                isRotated90 = true;
              }
              tkW = Math.round(moovBuf.readUInt32BE(dimOffset) / 65536);
              tkH = Math.round(moovBuf.readUInt32BE(dimOffset + 4) / 65536);
            }
          } else if (tType === 'mdia') {
            iterateBoxes(moovBuf, tStart, tEnd, (mType, mStart, mEnd) => {
              if (mType === 'hdlr' && mEnd - mStart >= 12) {
                handlerType = moovBuf.toString('ascii', mStart + 8, mStart + 12);
              } else if (mType === 'mdhd' && mEnd - mStart >= 24) {
                const version = moovBuf.readUInt8(mStart);
                if (version === 1 && mEnd - mStart >= 32) {
                  mediaTimescale = moovBuf.readUInt32BE(mStart + 20);
                  mediaDuration = readUInt64BEAsNumber(moovBuf, mStart + 24);
                } else if (version === 0) {
                  mediaTimescale = moovBuf.readUInt32BE(mStart + 12);
                  mediaDuration = moovBuf.readUInt32BE(mStart + 16);
                }
              } else if (mType === 'minf') {
                iterateBoxes(moovBuf, mStart, mEnd, (minfType, miStart, miEnd) => {
                  if (minfType === 'stbl') {
                    iterateBoxes(moovBuf, miStart, miEnd, (stType, sStart, sEnd) => {
                      if (stType === 'stts' && sEnd - sStart >= 8) {
                        const entryCount = moovBuf.readUInt32BE(sStart + 4);
                        let pos = sStart + 8;
                        for (let i = 0; i < entryCount && pos + 8 <= sEnd; i++) {
                          totalSamples += moovBuf.readUInt32BE(pos);
                          pos += 8;
                        }
                      }
                    });
                  }
                });
              }
            });
          }
        });

        if (handlerType === 'soun') {
          hasAudio = true;
        } else if (handlerType === 'vide') {
          if (tkW && tkH) {
            width = isRotated90 ? tkH : tkW;
            height = isRotated90 ? tkW : tkH;
          }
          if (totalSamples > 0 && mediaTimescale > 0 && mediaDuration > 0) {
            const sec = mediaDuration / mediaTimescale;
            if (sec > 0) fps = Number((totalSamples / sec).toFixed(3));
          }
        }
      }
    });

    if (movieDurationMs === null && width === null && height === null) {
      return null;
    }

    return {
      probeMethod: 'mp4-parser',
      durationMs: movieDurationMs,
      width,
      height,
      fps,
      hasAudio,
    };
  } finally {
    fs.closeSync(fd);
  }
}

// 轻量级 EBML/WebM 解析器（读取前 512KB 解析 Info & Tracks）
function readVint(buf, offset, isId) {
  if (offset >= buf.length) return null;
  const first = buf[offset];
  if (first === 0) return null;
  let mask = 0x80;
  let len = 1;
  while (len <= 8 && (first & mask) === 0) {
    mask >>= 1;
    len++;
  }
  if (len > 8 || offset + len > buf.length) return null;

  let value = isId ? first : (first & ~mask);
  for (let i = 1; i < len; i++) {
    value = value * 256 + buf[offset + i];
  }
  return { value, length: len };
}

function readEbmlUInt(buf, start, len) {
  let val = 0;
  for (let i = 0; i < len; i++) {
    val = val * 256 + buf[start + i];
  }
  return val;
}

function readEbmlFloat(buf, start, len) {
  if (len === 4) return buf.readFloatBE(start);
  if (len === 8) return buf.readDoubleBE(start);
  return null;
}

function parseWebmFile(filePath, fileSize) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const readLen = Math.min(fileSize, 512 * 1024);
    const buf = Buffer.alloc(readLen);
    fs.readSync(fd, buf, 0, readLen, 0);

    // 验证 EBML 魔数 0x1A45DFA3
    if (buf.length < 4 || buf.readUInt32BE(0) !== 0x1a45dfa3) {
      return null;
    }

    let timecodeScale = 1000000;
    let rawDuration = null;
    let width = null;
    let height = null;
    let hasAudio = false;

    const containers = new Set([
      0x18538067, // Segment
      0x1549a966, // Info
      0x1654ae6b, // Tracks
      0xae,       // TrackEntry
      0xe0,       // Video
    ]);

    function walk(start, end, depth) {
      if (depth > 6) return;
      let pos = start;
      while (pos < end) {
        const idObj = readVint(buf, pos, true);
        if (!idObj) break;
        pos += idObj.length;

        const sizeObj = readVint(buf, pos, false);
        if (!sizeObj) break;
        pos += sizeObj.length;

        // 未知大小（全 1）直接进入子元素扫描
        const unknownSize = sizeObj.value === Math.pow(2, 7 * sizeObj.length) - 1;
        const elemEnd = unknownSize ? end : Math.min(pos + sizeObj.value, end);

        if (idObj.value === 0x1f43b675) {
          // 遇到第一个 Cluster 即停止，元数据已结束
          break;
        } else if (containers.has(idObj.value)) {
          walk(pos, elemEnd, depth + 1);
        } else if (idObj.value === 0x2ad7b1 && elemEnd - pos <= 8) {
          timecodeScale = readEbmlUInt(buf, pos, elemEnd - pos);
        } else if (idObj.value === 0x4489) {
          rawDuration = readEbmlFloat(buf, pos, elemEnd - pos);
        } else if (idObj.value === 0xb0 && elemEnd - pos <= 4) {
          width = readEbmlUInt(buf, pos, elemEnd - pos);
        } else if (idObj.value === 0xba && elemEnd - pos <= 4) {
          height = readEbmlUInt(buf, pos, elemEnd - pos);
        } else if (idObj.value === 0x83 && elemEnd - pos === 1) {
          if (buf[pos] === 2) hasAudio = true;
        }

        if (unknownSize) break;
        pos = elemEnd;
      }
    }

    walk(0, buf.length, 0);

    const durationMs = rawDuration !== null
      ? Math.round((rawDuration * timecodeScale) / 1000000)
      : null;

    if (durationMs === null && width === null && height === null) {
      return null;
    }

    return {
      probeMethod: 'webm-parser',
      durationMs,
      width,
      height,
      fps: null,
      hasAudio,
    };
  } finally {
    fs.closeSync(fd);
  }
}

function main() {
  const inputPath = process.argv[2];
  if (!inputPath) {
    console.log(JSON.stringify({
      error: '缺少视频文件路径参数。用法：node probe_video.js "<视频路径>"',
    }, null, 2));
    process.exit(1);
  }

  const resolvedPath = path.resolve(inputPath);
  if (!fs.existsSync(resolvedPath)) {
    console.log(JSON.stringify({
      filePath: resolvedPath,
      exists: false,
      error: '文件不存在，请检查路径是否正确。',
    }, null, 2));
    process.exit(1);
  }

  const stat = fs.statSync(resolvedPath);
  if (!stat.isFile()) {
    console.log(JSON.stringify({
      filePath: resolvedPath,
      exists: true,
      error: '目标路径不是文件。',
    }, null, 2));
    process.exit(1);
  }

  const ext = path.extname(resolvedPath).toLowerCase();
  const readFileNativeSupported = ext === '.mp4' || ext === '.webm';

  let meta = tryFfprobe(resolvedPath);
  if (!meta) {
    if (ext === '.mp4' || ext === '.mov' || ext === '.m4v') {
      meta = parseMp4File(resolvedPath, stat.size);
    } else if (ext === '.webm' || ext === '.mkv') {
      meta = parseWebmFile(resolvedPath, stat.size);
    }
  }

  if (!meta) {
    meta = {
      probeMethod: 'fallback',
      durationMs: null,
      width: null,
      height: null,
      fps: null,
      hasAudio: null,
    };
  }

  const durationSec = meta.durationMs !== null
    ? Number((meta.durationMs / 1000).toFixed(2))
    : null;

  const warnings = [];
  if (!readFileNativeSupported) {
    warnings.push(`当前文件扩展名为 ${ext}，read_file 原生仅支持 .mp4 和 .webm，建议先用 ffmpeg 无损转封装为 .mp4 后再观看。`);
  }
  if (meta.durationMs === null) {
    warnings.push('未能自动解析精确时长，请用 read_file 按 45000ms~60000ms 步进分段读取直至视频结尾。');
  }

  const result = {
    filePath: resolvedPath,
    exists: true,
    extension: ext,
    fileSizeBytes: stat.size,
    fileSizeMB: Number((stat.size / (1024 * 1024)).toFixed(2)),
    readFileNativeSupported,
    probeMethod: meta.probeMethod,
    durationMs: meta.durationMs,
    durationSec,
    width: meta.width,
    height: meta.height,
    orientation: getOrientation(meta.width, meta.height),
    aspectRatio: formatAspectRatio(meta.width, meta.height),
    fps: meta.fps,
    hasAudio: meta.hasAudio,
    suggestedPass1Windows: buildSuggestedWindows(meta.durationMs, meta.hasAudio),
    warnings,
  };

  console.log(JSON.stringify(result, null, 2));
}

main();
