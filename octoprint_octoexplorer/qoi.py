# coding=utf-8
"""Tiny QOI ("Quite OK Image") decoder plus a PNG writer, pure Python.

PrusaSlicer embeds QOI thumbnails for printers with a built-in display (MK4,
XL, MINI, Core One) because the printer can decode them cheaply. Browsers
can't show QOI, so the thumbnail endpoint converts them to PNG. Thumbnails are
small (at most a few hundred pixels a side), so speed is not a concern.

Spec: https://qoiformat.org/qoi-specification.pdf
"""
from __future__ import absolute_import, unicode_literals

import struct
import zlib

MAX_PIXELS = 2048 * 2048  # refuse absurd headers instead of allocating memory

_OP_INDEX = 0x00
_OP_DIFF = 0x40
_OP_LUMA = 0x80
_OP_RUN = 0xC0
_OP_RGB = 0xFE
_OP_RGBA = 0xFF


class QoiError(ValueError):
    pass


def decode(data):
    """Return (width, height, channels, rgba_bytes) for QOI bytes."""
    if len(data) < 22 or data[:4] != b"qoif":
        raise QoiError("not a QOI image")
    width, height, channels, _colorspace = struct.unpack(">IIBB", data[4:14])
    if not width or not height or width * height > MAX_PIXELS:
        raise QoiError("bad QOI size")
    total = width * height
    out = bytearray(total * 4)
    index = [(0, 0, 0, 0)] * 64
    r, g, b, a = 0, 0, 0, 255
    pos = 14
    end = len(data) - 8  # 8-byte end marker
    px = 0
    run = 0
    while px < total:
        if run:
            run -= 1
        elif pos < end:
            b1 = data[pos]
            pos += 1
            if b1 == _OP_RGB:
                r, g, b = data[pos], data[pos + 1], data[pos + 2]
                pos += 3
            elif b1 == _OP_RGBA:
                r, g, b, a = data[pos], data[pos + 1], data[pos + 2], data[pos + 3]
                pos += 4
            else:
                tag = b1 & 0xC0
                if tag == _OP_INDEX:
                    r, g, b, a = index[b1]
                elif tag == _OP_DIFF:
                    r = (r + ((b1 >> 4) & 3) - 2) & 0xFF
                    g = (g + ((b1 >> 2) & 3) - 2) & 0xFF
                    b = (b + (b1 & 3) - 2) & 0xFF
                elif tag == _OP_LUMA:
                    b2 = data[pos]
                    pos += 1
                    dg = (b1 & 0x3F) - 32
                    r = (r + dg - 8 + ((b2 >> 4) & 0x0F)) & 0xFF
                    g = (g + dg) & 0xFF
                    b = (b + dg - 8 + (b2 & 0x0F)) & 0xFF
                else:  # _OP_RUN
                    run = b1 & 0x3F
            index[(r * 3 + g * 5 + b * 7 + a * 11) % 64] = (r, g, b, a)
        else:
            raise QoiError("truncated QOI data")
        o = px * 4
        out[o] = r
        out[o + 1] = g
        out[o + 2] = b
        out[o + 3] = a
        px += 1
    return width, height, channels, bytes(out)


def _chunk(kind, payload):
    body = kind + payload
    return struct.pack(">I", len(payload)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)


def encode_png(width, height, rgba):
    """Write 8-bit RGBA pixels as a PNG."""
    stride = width * 4
    raw = bytearray()
    for y in range(height):
        raw.append(0)  # filter: none
        raw.extend(rgba[y * stride:(y + 1) * stride])
    header = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return (b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", header)
            + _chunk(b"IDAT", zlib.compress(bytes(raw), 6)) + _chunk(b"IEND", b""))


def to_png(data):
    width, height, _channels, rgba = decode(data)
    return encode_png(width, height, rgba)
