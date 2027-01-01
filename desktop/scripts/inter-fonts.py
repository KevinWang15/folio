#!/usr/bin/env python3
"""Writes the search box's type, desktop/native/assets/fonts/Inter-{Regular,Medium,SemiBold}.ttf:
static instances (weights 400, 500, 600) of the Inter Folio's web app ships
(node_modules/@fontsource-variable/inter, its Latin subset), which the native text systems take.
Run after updating that package: `python3 desktop/scripts/inter-fonts.py` (needs fontTools and
brotli). Inter is under the SIL Open Font License (assets/fonts/OFL.txt)."""
import io
import shutil
import sys
from pathlib import Path

from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / 'node_modules/@fontsource-variable/inter'
OUT = ROOT / 'desktop/native/assets/fonts'
WEIGHTS = {'Regular': 400, 'Medium': 500, 'SemiBold': 600}


def named(font: TTFont, style: str) -> None:
    """Names the instance as a static face of the family Inter."""
    names = font['name']
    for record in list(names.names):
        if record.nameID in (1, 2, 4, 6, 16, 17, 25):
            names.removeNames(nameID=record.nameID)
    full = 'Inter' if style == 'Regular' else f'Inter {style}'
    # Regular and Bold are the classic styles; the others are their own family for legacy APIs.
    legacy_family, legacy_style = ('Inter', 'Regular') if style == 'Regular' else (full, 'Regular')
    for name_id, text in ((1, legacy_family), (2, legacy_style), (4, full), (6, f'Inter-{style}'), (16, 'Inter'), (17, style)):
        names.setName(text, name_id, 3, 1, 0x409)
        names.setName(text, name_id, 1, 0, 0)
    font['OS/2'].usWeightClass = WEIGHTS[style]


def main() -> None:
    variable = SOURCE / 'files/inter-latin-wght-normal.woff2'
    if not variable.exists():
        sys.exit(f'{variable} is missing: run npm install')
    OUT.mkdir(parents=True, exist_ok=True)
    data = variable.read_bytes()
    for style, weight in WEIGHTS.items():
        font = TTFont(io.BytesIO(data))
        font.flavor = None
        instance = instantiateVariableFont(font, {'wght': weight})
        named(instance, style)
        path = OUT / f'Inter-{style}.ttf'
        instance.save(path)
        print(path.relative_to(ROOT))
    shutil.copy(SOURCE / 'LICENSE', OUT / 'OFL.txt')
    print((OUT / 'OFL.txt').relative_to(ROOT))


if __name__ == '__main__':
    main()
