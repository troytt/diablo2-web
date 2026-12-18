#!/usr/bin/env python3
"""Minimal raw D2GS client for driving `d2gsprobe.exe serve` (reverse-engineering oracle).

Usage:
  gsclient.py <charName> <classId> <gameId> <token> <holdSeconds> <out.s2c.bin> \
      [leave|drop] [extras] [--delay=<sec>] [--actions=<t:hex,...>] \
      [--out-meta=<json>] [--host=<addr>] [--port=<n>] [--connect-timeout=<sec>]

Connects to 127.0.0.1:4000, sends C2S 0x68 (token, gameId, class, version 0x0D, name), waits for
the server reply (S2C 0x01, 0x00, 0x02), sends C2S 0x6B, holds the connection while executing any
scheduled `--actions`, then either sends C2S 0x69 (`leave`) or closes the socket (`drop`).
The raw compressed S2C stream is written to <out.s2c.bin> as records of (f64 seconds, u32 length,
bytes); decode it with decode-s2c.ts.

extras (comma separated):
  noping    do not send C2S 0x6D
  fastping  ping every 200 ms instead of every 5 s
  swap      send C2S 0x60 (weapon swap) 3s after C2S 0x6B
  gold      send C2S 0x50 (drop 1 gold from unit 1) 3s after C2S 0x6B
  stat      send C2S 0x3A (add 1 strength point) 3s after C2S 0x6B
"""
import json
import socket
import struct
import sys
import time


def parse_args(argv):
    pos = []
    opts = {
        'delay': 0.0,
        'actions': [],
        'out_meta': None,
        'host': '127.0.0.1',
        'port': 4000,
        'connect_timeout': 10.0,
        'wait_02_timeout': 4.0,
    }
    for a in argv[1:]:
        if a.startswith('--delay='):
            opts['delay'] = float(a.split('=', 1)[1])
        elif a.startswith('--actions='):
            spec = a.split('=', 1)[1].strip()
            if spec:
                for item in spec.split(','):
                    item = item.strip()
                    if not item:
                        continue
                    t_str, hex_str = item.split(':', 1)
                    opts['actions'].append((float(t_str), bytes.fromhex(hex_str)))
        elif a.startswith('--out-meta='):
            opts['out_meta'] = a.split('=', 1)[1]
        elif a.startswith('--host='):
            opts['host'] = a.split('=', 1)[1]
        elif a.startswith('--port='):
            opts['port'] = int(a.split('=', 1)[1])
        elif a.startswith('--connect-timeout='):
            opts['connect_timeout'] = float(a.split('=', 1)[1])
        elif a.startswith('--wait-02-timeout='):
            opts['wait_02_timeout'] = float(a.split('=', 1)[1])
        else:
            pos.append(a)
    if len(pos) < 6:
        raise SystemExit(
            'usage: gsclient.py <charName> <classId> <gameId> <token> <holdSeconds> <out.s2c.bin> '
            '[leave|drop] [extras] [--delay=<sec>] [--actions=<t:hex,...>] [--out-meta=<json>]'
        )
    name = pos[0]
    cls = int(pos[1])
    game_id = int(pos[2])
    token = int(pos[3], 0)
    hold = float(pos[4])
    out = pos[5]
    mode = pos[6] if len(pos) > 6 else 'leave'
    extra = [x for x in pos[7].split(',') if x] if len(pos) > 7 else []
    opts['actions'].sort(key=lambda pair: pair[0])
    return name, cls, game_id, token, hold, out, mode, extra, opts


def main():
    name, cls, game_id, token, hold, out, mode, extra, opts = parse_args(sys.argv)
    if opts['delay'] > 0:
        time.sleep(opts['delay'])

    t0 = time.time()
    log = open(out + '.log', 'w')
    raw = open(out, 'wb')
    c2s_sent = []
    s2c_chunks = []
    saw_eof = False

    def note(msg):
        line = '[%7.3f] %s' % (time.time() - t0, msg)
        print(line)
        log.write(line + '\n')
        log.flush()

    def send_c2s(sock, pkt, label=''):
        sock.sendall(pkt)
        dt = round(time.time() - t0, 4)
        hx = pkt.hex()
        c2s_sent.append({'tSec': dt, 'hex': hx})
        note('C2S%s %d bytes: %s' % ((' ' + label) if label else '', len(pkt), hx))

    def recv_some(sock, wait):
        nonlocal saw_eof
        sock.settimeout(wait)
        total = 0
        try:
            while True:
                d = sock.recv(65536)
                if not d:
                    saw_eof = True
                    note('S2C <EOF>')
                    return -1
                dt = time.time() - t0
                raw.write(struct.pack('<dI', dt, len(d)) + d)
                raw.flush()
                s2c_chunks.append({'tSec': round(dt, 4), 'len': len(d), 'hex': d.hex()})
                total += len(d)
                note('S2C %d bytes: %s' % (len(d), d[:24].hex()))
                sock.settimeout(0.15)
        except socket.timeout:
            return total
        except ConnectionResetError:
            saw_eof = True
            note('S2C <RST>')
            return -1

    deadline = time.time() + opts['connect_timeout']
    s = None
    while True:
        try:
            s = socket.create_connection((opts['host'], opts['port']), timeout=2.0)
            break
        except OSError:
            if time.time() >= deadline:
                raise
            time.sleep(0.1)

    note('connected')
    recv_some(s, 0.8)

    pkt68 = (
        bytes([0x68])
        + struct.pack('<IHBIII', token, game_id, cls, 0x0D, 0xED5DCC50, 0x91A519B6)
        + bytes([0])
        + name.encode('ascii').ljust(16, b'\0')
    )
    assert len(pkt68) == 37
    send_c2s(s, pkt68, '0x68')

    # Wait for S2C 0x01/0x00 and host-delivered S2C 0x02 (up to wait_02_timeout).
    wait_start = time.time()
    last_rx = wait_start
    alive = True
    got_any = 0
    while time.time() - wait_start < opts['wait_02_timeout']:
        r = recv_some(s, 0.35)
        if r < 0:
            alive = False
            break
        if r > 0:
            got_any += r
            last_rx = time.time()
        elif got_any > 0 and (time.time() - last_rx) >= 0.35:
            break

    if alive and got_any > 0:
        send_c2s(s, bytes([0x6B]), '0x6B')
        end = time.time() + hold
        tick = 1000
        entered = time.time()
        last_ping = entered
        acted_legacy = False
        action_idx = 0
        actions = opts['actions']
        ping_period = 0.2 if 'fastping' in extra else 5.0

        while alive and time.time() < end:
            if recv_some(s, 0.08) < 0:
                alive = False
                break
            now = time.time()
            elapsed = now - entered
            while action_idx < len(actions) and elapsed >= actions[action_idx][0]:
                _, payload = actions[action_idx]
                send_c2s(s, payload, 'action#%d' % action_idx)
                action_idx += 1
            if 'noping' not in extra and now - last_ping >= ping_period:
                # Stock client pings every 5000 ms. C2S 0x6D is 13 bytes (D2Net size table 0x6FBFABD8).
                last_ping = now
                tick += int(ping_period * 1000)
                send_c2s(s, bytes([0x6D]) + struct.pack('<III', tick, 0, 0), '0x6D')
            if not acted_legacy and elapsed >= 3.0:
                acted_legacy = True
                if 'swap' in extra:
                    send_c2s(s, bytes([0x60]), '0x60')
                if 'gold' in extra:
                    send_c2s(s, bytes([0x50]) + struct.pack('<II', 1, 1), '0x50')
                if 'stat' in extra:
                    send_c2s(s, bytes([0x3A, 0x00, 0x00]), '0x3A')

        if alive and mode == 'leave':
            send_c2s(s, bytes([0x69]), '0x69')
            recv_some(s, 2.0)

    note('closing (%s)' % mode)
    s.close()
    raw.close()
    log.close()

    if opts['out_meta']:
        meta = {
            'charName': name,
            'classId': cls,
            'gameId': game_id,
            'token': token,
            'mode': mode,
            'delaySec': opts['delay'],
            'holdSec': hold,
            'eof': saw_eof,
            'c2sSent': c2s_sent,
            's2cChunks': s2c_chunks,
        }
        with open(opts['out_meta'], 'w') as mf:
            json.dump(meta, mf, indent=2)


if __name__ == '__main__':
    main()
