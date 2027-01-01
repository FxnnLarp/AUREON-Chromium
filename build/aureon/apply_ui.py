"""Apply the AUREON UI to the pinned Chromium checkout before GN generation."""
from pathlib import Path
import shutil
import sys

assets = Path(__file__).resolve().parent
src = Path(sys.argv[1])
ntp = src / 'chrome/browser/resources/new_tab_page'
mixers = src / 'chrome/browser/ui/color/chrome_color_mixers.cc'


def insert(path, anchor, addition):
    source = path.read_text(encoding='utf-8')
    if addition in source:
        return
    if source.count(anchor) != 1:
        raise RuntimeError(f'Check Chromium UI integration in {path}: {anchor}')
    path.write_text(source.replace(anchor, addition + anchor), encoding='utf-8')


insert(ntp / 'BUILD.gn', '  ts_files = all_ts_files', '  # AUREON new tab module\n')
insert(ntp / 'BUILD.gn', '  css_files = all_css_files', '  ts_files += [ "aureon.ts" ]\n')
insert(ntp / 'new_tab_page.ts', '/**', "import './aureon.js';\n")
for name in ['new_tab_page.html', 'aureon.ts']:
    shutil.copyfile(assets / name, ntp / name)

insert(mixers, '#include "chrome/browser/ui/color/chrome_color_mixer.h"', '''#include "chrome/browser/ui/color/chrome_color_id.h"
#include "third_party/skia/include/core/SkColor.h"
#include "ui/color/color_mixer.h"
#include "ui/color/color_provider.h"
#include "ui/color/color_provider_key.h"
#include "ui/color/color_recipe.h"
''')
insert(mixers, '  // Must be the last one in order to override other mixer colors.', '''  // Preserve native accessibility, theme and app overrides.
  if (key.contrast_mode == ui::ColorProviderKey::ContrastMode::kNormal &&
      key.forced_colors == ui::ColorProviderKey::ForcedColors::kNone &&
      !key.app_controller) {
    auto& aureon = provider->AddMixer();
    constexpr SkColor gold = SkColorSetRGB(0xED, 0xCF, 0x91);
    constexpr SkColor surface = SkColorSetRGB(0x19, 0x19, 0x1C);
    aureon[kColorToolbar] = {surface};
    aureon[kColorToolbarText] = {SK_ColorWHITE};
    aureon[kColorToolbarButtonIcon] = {gold};
    aureon[kColorTabBackgroundActiveFrameActive] = {surface};
    aureon[kColorTabForegroundActiveFrameActive] = {gold};
    aureon[kColorTabBackgroundActiveFrameInactive] = {surface};
    aureon[kColorTabForegroundActiveFrameInactive] = {gold};
  }

''')
