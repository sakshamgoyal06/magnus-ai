"""Cut LifeOS's font files from the Anek Devanagari variable font (Ek Type, SIL OFL 1.1).

Two changes: fixed weights and widths, and line metrics that centre Latin text in a button (the
original leaves room for tall conjuncts, which pushes English up). Devanagari still fits its line.
Usage: python design/fonts.py AnekDevanagari[wdth,wght].ttf out_dir
"""
import sys
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

CUTS = [("LifeOS_Body", 420, 100), ("LifeOS_Medium", 540, 100), ("LifeOS_Semi", 640, 100), ("LifeOS_Head", 660, 112), ("LifeOS_Bold", 760, 116)]
src, out = sys.argv[1:3]
for name, wght, wdth in CUTS:
    f = instantiateVariableFont(TTFont(src), {"wght": wght, "wdth": wdth})
    for table, up, down in (("hhea", "ascent", "descent"), ("OS/2", "sTypoAscender", "sTypoDescender")):
        setattr(f[table], up, 1920)
        setattr(f[table], down, -640)
    # The source marks the middle dot as a combining mark, which takes its width away: "a · b" came out as "a ·b".
    f["GDEF"].table.GlyphClassDef.classDefs["periodcentered"] = 1
    f["OS/2"].usWinAscent, f["OS/2"].usWinDescent = 1920, 640
    for i, v in ((1, name), (2, "Regular"), (4, name), (6, name), (16, name), (17, "Regular")):
        f["name"].setName(v, i, 3, 1, 0x409)
    f.save(f"{out}/{name}.ttf")
