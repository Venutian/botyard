#!/usr/bin/env python3
"""One picture of the PC's first screen on Wayland, as raw pixels on stdout, for the phone's screen view.

A screen that is asleep is woken first (wlr-output-power), since an asleep screen draws nothing to copy.
It speaks the Wayland protocol itself (ext-image-copy-capture-v1, which COSMIC, recent wlroots and KDE
offer) with nothing but the standard library, so no screenshot tool or portal dialog is needed.

stdout: one line "WIDTH HEIGHT STRIDE PIXFMT\\n", then the pixels; PIXFMT is ffmpeg's name for them.
Exit 2 when the compositor has no such protocol, 1 on any other failure.
"""
import array
import os
import socket
import struct
import sys

# wl_shm formats to ffmpeg pixel formats (both little-endian, so XRGB8888 is B, G, R, X in memory).
FORMATS = {0: 'bgra', 1: 'bgr0', 0x34324241: 'rgba', 0x34324258: 'rgb0'}


class Wayland:
    def __init__(self):
        path = os.path.join(os.environ['XDG_RUNTIME_DIR'], os.environ.get('WAYLAND_DISPLAY', 'wayland-0'))
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.connect(path)
        self.next_id = 2
        self.buf = b''

    def new(self):
        self.next_id += 1
        return self.next_id

    def send(self, obj, op, payload=b'', fd=None):
        data = struct.pack('<IHH', obj, op, 8 + len(payload)) + payload
        if fd is None:
            self.sock.sendall(data)
        else:
            self.sock.sendmsg([data], [(socket.SOL_SOCKET, socket.SCM_RIGHTS, array.array('i', [fd]))])

    def read(self):
        """The next event: (object, opcode, body)."""
        while True:
            if len(self.buf) >= 8:
                obj, op, size = struct.unpack('<IHH', self.buf[:8])
                if len(self.buf) >= size:
                    body, self.buf = self.buf[8:size], self.buf[size:]
                    if obj == 1 and op == 0:
                        code, = struct.unpack('<I', body[4:8])
                        raise RuntimeError(f'wayland error {code}: {text(body[8:])}')
                    return obj, op, body
            chunk = self.sock.recv(65536)
            if not chunk:
                raise RuntimeError('the compositor closed the connection')
            self.buf += chunk


def string(s):
    b = s.encode() + b'\0'
    return struct.pack('<I', len(b)) + b + b'\0' * (-len(b) % 4)


def text(body):
    n, = struct.unpack('<I', body[:4])
    return body[4:4 + n - 1].decode(errors='replace')


def main():
    w = Wayland()
    registry = 2
    w.send(1, 1, struct.pack('<I', registry))
    sync = w.new()
    w.send(1, 0, struct.pack('<I', sync))
    globals_ = {}
    while True:
        obj, op, body = w.read()
        if obj == registry and op == 0:
            name, = struct.unpack('<I', body[:4])
            iface = text(body[4:])
            version, = struct.unpack('<I', body[-4:])
            globals_.setdefault(iface, (name, version))
        if obj == sync:
            break
    need = ['wl_shm', 'wl_output', 'ext_output_image_capture_source_manager_v1', 'ext_image_copy_capture_manager_v1']
    if any(n not in globals_ for n in need):
        sys.stderr.write('this compositor offers no ext-image-copy-capture\n')
        return 2

    def bind(iface, version):
        new = w.new()
        name, _ = globals_[iface]
        w.send(registry, 0, struct.pack('<I', name) + string(iface) + struct.pack('<II', version, new))
        return new

    shm = bind('wl_shm', 1)
    output = bind('wl_output', 1)
    sources = bind('ext_output_image_capture_source_manager_v1', 1)
    capture = bind('ext_image_copy_capture_manager_v1', 1)
    # A screen that is asleep draws no frames, so there would be nothing to copy: wake it, as a key press would.
    if 'zwlr_output_power_manager_v1' in globals_:
        manager = bind('zwlr_output_power_manager_v1', 1)
        power = w.new()
        w.send(manager, 0, struct.pack('<II', power, output))
        w.send(power, 0, struct.pack('<I', 1))
    source = w.new()
    w.send(sources, 0, struct.pack('<II', source, output))
    session = w.new()
    w.send(capture, 0, struct.pack('<III', session, source, 0))

    size, formats = None, []
    while True:
        obj, op, body = w.read()
        if obj != session:
            continue
        if op == 0:
            size = struct.unpack('<II', body[:8])
        elif op == 1:
            formats.append(struct.unpack('<I', body[:4])[0])
        elif op == 4:
            break
        elif op == 5:
            raise RuntimeError('the capture session stopped')
    fmt = next((f for f in (1, 0, 0x34324258, 0x34324241) if f in formats), None)
    if not size or fmt is None:
        raise RuntimeError(f'no pixel format this reads: {formats}')
    width, height = size
    stride = width * 4
    length = stride * height
    fd = os.memfd_create('botyard-screen')
    os.ftruncate(fd, length)
    pool = w.new()
    w.send(shm, 0, struct.pack('<Ii', pool, length), fd=fd)
    buffer = w.new()
    w.send(pool, 0, struct.pack('<Iiiiii', buffer, 0, width, height, stride, fmt))
    frame = w.new()
    w.send(session, 0, struct.pack('<I', frame))
    w.send(frame, 1, struct.pack('<I', buffer))
    w.send(frame, 2, struct.pack('<iiii', 0, 0, width, height))
    w.send(frame, 3)
    while True:
        obj, op, body = w.read()
        if obj == frame and op == 3:
            break
        if obj == frame and op == 4:
            raise RuntimeError(f'the capture failed ({struct.unpack("<I", body[:4])[0]})')
    pixels = os.pread(fd, length, 0)
    out = sys.stdout.buffer
    out.write(f'{width} {height} {stride} {FORMATS[fmt]}\n'.encode())
    out.write(pixels)
    out.flush()
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as err:  # noqa: BLE001 - one line for the door to show
        sys.stderr.write(f'{err}\n')
        sys.exit(1)
