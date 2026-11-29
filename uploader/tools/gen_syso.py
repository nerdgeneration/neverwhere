#!/usr/bin/env python3
"""Writes a Windows resource object (.syso) that the Go linker embeds in the
exe: the application icon, version/publisher information and a manifest.

    gen_syso.py <version> <icon.ico> <out.syso>
"""
import struct
import sys

COMPANY = "Neverwhere Guild"
PRODUCT = "Neverwhere Uploader"
DESCRIPTION = "Neverwhere Uploader - guild roster sync for World of Warcraft"
URL = "https://neverwhereguild.eu"
EXE = "NeverwhereUploader.exe"

RT_ICON, RT_GROUP_ICON, RT_VERSION, RT_MANIFEST = 3, 14, 16, 24
LANG = 0x0409

MANIFEST = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <assemblyIdentity type="win32" name="NeverwhereGuild.NeverwhereUploader" version="%s" processorArchitecture="amd64"/>
  <description>%s</description>
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3">
    <security>
      <requestedPrivileges>
        <requestedExecutionLevel level="asInvoker" uiAccess="false"/>
      </requestedPrivileges>
    </security>
  </trustInfo>
  <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1">
    <application>
      <supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}"/>
    </application>
  </compatibility>
</assembly>
"""


def pad4(b):
    return b + b"\0" * (-len(b) % 4)


def wide(s):
    return (s + "\0").encode("utf-16-le")


def node(key, value=b"", text=False, children=()):
    """One block of a VERSIONINFO resource; every block starts 4-aligned."""
    value_len = len(value) // 2 if text else len(value)
    body = pad4(b"\0" * 6 + wide(key))
    body += value
    for child in children:
        body = pad4(body) + child
    return struct.pack("<HHH", len(body), value_len, 1 if text else 0) + body[6:]


def version_resource(version):
    parts = [int(p) for p in version.split(".")] + [0, 0, 0]
    ms, ls = parts[0] << 16 | parts[1], parts[2] << 16 | parts[3]
    fixed = struct.pack("<13I", 0xFEEF04BD, 0x10000, ms, ls, ms, ls, 0x3F, 0, 0x40004, 1, 0, 0, 0)
    strings = [
        ("CompanyName", COMPANY),
        ("FileDescription", DESCRIPTION),
        ("FileVersion", version),
        ("InternalName", "NeverwhereUploader"),
        ("LegalCopyright", COMPANY),
        ("OriginalFilename", EXE),
        ("ProductName", PRODUCT),
        ("ProductVersion", version),
        ("Comments", URL),
    ]
    table = node("040904B0", children=[node(k, wide(v), text=True) for k, v in strings])
    return node(
        "VS_VERSION_INFO",
        fixed,
        children=[
            node("StringFileInfo", text=True, children=[table]),
            node("VarFileInfo", text=True, children=[node("Translation", struct.pack("<HH", LANG, 0x04B0))]),
        ],
    )


def icon_resources(ico):
    reserved, kind, count = struct.unpack_from("<HHH", ico, 0)
    if reserved != 0 or kind != 1:
        raise SystemExit("not an .ico file")
    group = struct.pack("<HHH", 0, 1, count)
    images = []
    for i in range(count):
        entry = ico[6 + 16 * i : 22 + 16 * i]
        size, offset = struct.unpack_from("<II", entry, 8)
        images.append((i + 1, ico[offset : offset + size]))
        group += entry[:12] + struct.pack("<H", i + 1)
    return images, group


def build(version, ico):
    images, group = icon_resources(ico)
    # type -> [(id, data)], both levels sorted by id as the format requires.
    tree = {
        RT_ICON: images,
        RT_GROUP_ICON: [(1, group)],
        RT_VERSION: [(1, version_resource(version))],
        RT_MANIFEST: [(1, (MANIFEST % (version + ".0", DESCRIPTION)).encode())],
    }
    types = sorted(tree)
    leaves = [(t, i, d) for t in types for i, d in tree[t]]

    def dir_size(n):
        return 16 + 8 * n

    # Layout: root dir, one dir per type, one dir per resource, data entries, data.
    type_off, off = {}, dir_size(len(types))
    for t in types:
        type_off[t] = off
        off += dir_size(len(tree[t]))
    lang_off = {}
    for t, i, _ in leaves:
        lang_off[t, i] = off
        off += dir_size(1)
    entry_off = {}
    for t, i, _ in leaves:
        entry_off[t, i] = off
        off += 16
    data_off = {}
    for t, i, d in leaves:
        data_off[t, i] = off
        off += len(pad4(d))

    def directory(entries):
        out = struct.pack("<IIHHHH", 0, 0, 0, 0, 0, len(entries))
        for ident, target, is_dir in entries:
            out += struct.pack("<II", ident, target | (0x80000000 if is_dir else 0))
        return out

    sec = directory([(t, type_off[t], True) for t in types])
    for t in types:
        sec += directory([(i, lang_off[t, i], True) for i, _ in tree[t]])
    for t, i, _ in leaves:
        sec += directory([(LANG, entry_off[t, i], False)])
    relocs = []
    for t, i, d in leaves:
        relocs.append(len(sec))  # the data address must become an RVA
        sec += struct.pack("<IIII", data_off[t, i], len(d), 0, 0)
    for t, i, d in leaves:
        sec += pad4(d)
    assert len(sec) == off

    # COFF object: header, one section header, section data, relocations, symbols.
    raw_ptr = 20 + 40
    rel_ptr = raw_ptr + len(sec)
    sym_ptr = rel_ptr + 10 * len(relocs)
    out = struct.pack("<HHIIIHH", 0x8664, 1, 0, sym_ptr, 1, 0, 0)
    out += struct.pack("<8sIIIIIIHHI", b".rsrc", 0, 0, len(sec), raw_ptr, rel_ptr, 0, len(relocs), 0, 0x40000040)
    out += sec
    for r in relocs:
        out += struct.pack("<IIH", r, 0, 3)  # IMAGE_REL_AMD64_ADDR32NB against symbol 0
    out += struct.pack("<8sIhHBB", b".rsrc", 0, 1, 0, 3, 0)
    out += struct.pack("<I", 4)  # empty string table
    return out


if __name__ == "__main__":
    if len(sys.argv) != 4:
        raise SystemExit(__doc__)
    with open(sys.argv[2], "rb") as f:
        icon = f.read()
    with open(sys.argv[3], "wb") as f:
        f.write(build(sys.argv[1], icon))
