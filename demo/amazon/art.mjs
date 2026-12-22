// Original drawings for the demo's items. Nothing here copies a real product.
const box=(inner,bg)=>'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96" width="384" height="384"><rect width="96" height="96" rx="8" fill="'+bg+'"/>'+inner+'</svg>';
const zigzag=(y,color)=>'<path d="M27 '+y+' l4 -4 4 4 4 -4 4 4 4 -4 4 4 4 -4 4 4 4 -4 4 4" fill="none" stroke="'+color+'" stroke-width="2"/>';
const bulbs=[[29,33],[36,37],[44,39],[52,39],[60,37],[67,33]].map(([x,y],i)=>'<circle cx="'+x+'" cy="'+y+'" r="2.4" fill="'+['#fde047','#4ade80','#60a5fa'][i%3]+'"/>').join('');

const sweater=box('<path d="M32 18 L16 28 L7 66 L18 70 L26 46 L26 82 L70 82 L70 46 L78 70 L89 66 L80 28 L64 18 Q48 28 32 18Z" fill="#c81e1e"/>'
  +'<path d="M32 18 Q48 28 64 18 L62 14 Q48 22 34 14Z" fill="#15803d"/><path d="M26 78 H70 V83 H26Z M7 66 L18 70 L17 74 L6 70Z M89 66 L78 70 L79 74 L90 70Z" fill="#15803d"/>'
  +'<path d="M27 32 Q48 46 69 32" fill="none" stroke="#14532d" stroke-width="1.2"/>'+bulbs+zigzag(76,'#fff')
  +'<g stroke="#5b3413" stroke-width="2.2" fill="none" stroke-linecap="round"><path d="M41 53 L34 43 M38 49 L32 49 M36.500 46 L38 41"/><path d="M55 53 L62 43 M58 49 L64 49 M59.500 46 L58 41"/></g>'
  +'<ellipse cx="48" cy="59" rx="9.500" ry="11" fill="#a16207"/><path d="M39 54 l-6 -1 4 5Z M57 54 l6 -1 -4 5Z" fill="#a16207"/>'
  +'<circle cx="44" cy="56" r="2.800" fill="#fff"/><circle cx="52.500" cy="56" r="2.800" fill="#fff"/><circle cx="45" cy="57" r="1.200"/><circle cx="51.300" cy="55" r="1.200"/>'
  +'<circle cx="48" cy="64" r="4.200" fill="#ef4444" stroke="#fde047" stroke-width="1.300"/>','#fdf2e4');

const snowman=box('<rect y="84" width="96" height="12" fill="#e2e8f0"/><path d="M66 84 V68 L75 60 L84 68 V84Z" fill="#b45309"/><path d="M63 69 L75 58 L87 69Z" fill="#7c2d12"/><rect x="73" y="75" width="5" height="9" fill="#fde68a"/>'
  +'<path d="M30 40 L6 84 M50 40 L62 84" stroke="#64748b" stroke-width="1"/><g fill="#fff" stroke="#94a3b8" stroke-width="1.300"><circle cx="38" cy="68" r="18"/><circle cx="38" cy="43" r="13"/><circle cx="38" cy="24" r="10"/></g>'
  +'<path d="M29 16 H47 V18.500 H29Z M32 4 H44 V16 H32Z" fill="#1f2937"/><path d="M32 12 H44 V15 H32Z" fill="#dc2626"/><circle cx="34.500" cy="22" r="1.400"/><circle cx="41.500" cy="22" r="1.400"/>'
  +'<path d="M38 25 L49 27.500 L38 28.500Z" fill="#f97316"/><path d="M29 32 Q38 37 47 32 L48 36 Q38 41 28 36Z M44 36 L49 49 L44 50 L41 38Z" fill="#dc2626"/>'
  +'<circle cx="38" cy="44" r="1.500"/><circle cx="38" cy="50" r="1.500"/><circle cx="38" cy="62" r="1.700"/><circle cx="38" cy="70" r="1.700"/>','#1e3a5f');

const plain=(name,color)=>box('<text x="48" y="54" font-family="sans-serif" font-size="15" fill="#fff" text-anchor="middle">'+name+'</text>',color);
export const ART={sweater,snowman,shoes:plain('shoes','#6b7280'),mug:plain('mug','#1d4ed8'),grinder:plain('grinder','#1f2937'),case:plain('case','#94a3b8')};
