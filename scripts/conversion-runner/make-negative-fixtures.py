#!/usr/bin/env python3
"""Build synthetic files for rejecting active or malformed input."""

import sys
import zlib
from pathlib import Path
from zipfile import ZipFile

fixtures = Path(sys.argv[1])
target = Path(sys.argv[2])
target.mkdir(parents=True, exist_ok=True)

(target / 'broken.jpg').write_bytes(b'not a JPEG')

png = (fixtures / 'gradient.png').read_bytes()
ihdr_end = 8 + 12 + int.from_bytes(png[8:12], 'big')
kind = b'acTL'
data = (2).to_bytes(4, 'big') + (0).to_bytes(4, 'big')
chunk = len(data).to_bytes(4, 'big') + kind + data
chunk += zlib.crc32(kind + data).to_bytes(4, 'big')
(target / 'animated.png').write_bytes(png[:ihdr_end] + chunk + png[ihdr_end:])

source = fixtures / 'cyrillic-table.docx'
for name in ['external.docx', 'dtd.docx']:
    with ZipFile(source) as original, ZipFile(target / name, 'w') as output:
        for info in original.infolist():
            data = original.read(info.filename)
            if name == 'external.docx' and info.filename == '_rels/.rels':
                insert = b'<Relationship Id="external-test" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.invalid/test" TargetMode="External"/>'
                data = data.replace(b'</Relationships>', insert + b'</Relationships>')
            if name == 'dtd.docx' and info.filename == 'word/document.xml':
                data += b'<!DOCTYPE synthetic>'
            output.writestr(info, data)
