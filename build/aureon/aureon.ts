export {};
const lines = document.querySelector<SVGGElement>('#lines');
if (lines) {
for (let i = 0; i < 38; i++) {
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', `M0 ${55+i*7} C360 ${365-i*3} 440 ${180+i*6} 760 ${295+i*3} S1220 ${25+i*9} 1440 ${75+i*5}`);
  path.setAttribute('opacity', String(.72-i*.016));
  lines.append(path);
}

const engines = ['https://search.brave.com/search', 'https://www.google.com/search', 'https://duckduckgo.com/'];
const select = document.querySelector('select')!;
const form = document.querySelector('form')!;
try {
  const index = engines.indexOf(localStorage.getItem('engine') ?? '');
  if (index >= 0) select.selectedIndex = index;
} catch {}
form.action = engines[select.selectedIndex]!;
select.onchange = () => {
  form.action = engines[select.selectedIndex]!;
  try { localStorage.setItem('engine', form.action); } catch {}
};

const picker = document.querySelector<HTMLInputElement>('input[type=file]')!;
const dialog = document.querySelector('dialog')!;
const image = dialog.querySelector('img')!;
const [prev, close, next] = dialog.querySelectorAll('button');
let files: File[] = [], index = 0, reader: FileReader|undefined;
function show(offset: number) {
  reader?.abort();
  index = (index + offset + files.length) % files.length;
  const file = files[index]!;
  image.removeAttribute('src');
  dialog.querySelector('output')!.textContent = `${index+1} / ${files.length} · ${file.name}`;
  const current = reader = new FileReader();
  reader.onload = () => { image.src = String(current.result); };
  reader.readAsDataURL(file);
}
picker.onchange = () => {
  files = Array.from(picker.files ?? []).filter(f => ['image/png','image/jpeg','image/webp'].includes(f.type));
  picker.value = '';
  if (!files.length) return;
  index = 0;
  dialog.showModal();
  show(0);
};
prev!.onclick = () => show(-1);
next!.onclick = () => show(1);
close!.onclick = () => dialog.close();
dialog.onclose = () => {
  reader?.abort();
  reader = undefined;
  files = [];
  image.removeAttribute('src');
  dialog.querySelector('output')!.textContent = '';
};
}
