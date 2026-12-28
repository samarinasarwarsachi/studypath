// PATH: StudyPath/frontend/src/EmojiPicker.tsx  (new file)
import React, { useMemo, useState } from 'react';

/* Shared emoji keyboard (no extra package needed): tabs, a "recent" row, and one tap picks the emoji. */
const SETS: Array<{ id: string; label: string; icon: string; list: string }> = [
  { id: 'smileys', label: 'Smileys', icon: '😀', list: '😀 😃 😄 😁 😆 😅 😂 🤣 🥲 🥹 ☺️ 😊 😇 🙂 🙃 😉 😌 😍 🥰 😘 😗 😙 😚 😋 😛 😝 😜 🤪 🤨 🧐 🤓 😎 🥸 🤩 🥳 😏 😒 😞 😔 😟 😕 🙁 ☹️ 😣 😖 😫 😩 🥺 😢 😭 😮‍💨 😤 😠 😡 🤬 🤯 😳 🥵 🥶 😱 😨 😰 😥 😓 🫣 🤗 🫡 🤔 🫢 🤭 🤫 🤥 😶 😶‍🌫️ 😐 😑 😬 🫠 🙄 😯 😦 😧 😮 😲 🥱 😴 🤤 😪 😵 😵‍💫 🫨 🤐 🥴 🤢 🤮 🤧 😷 🤒 🤕 🤑 🤠 😈 👿 👹 👺 🤡 💩 👻 💀 ☠️ 👽 👾 🤖 🎃 😺 😸 😹 😻 😼 😽 🙀 😿 😾' },
  { id: 'people', label: 'People', icon: '👋', list: '👋 🤚 🖐️ ✋ 🖖 🫱 🫲 🫳 🫴 👌 🤌 🤏 ✌️ 🤞 🫰 🤟 🤘 🤙 👈 👉 👆 🖕 👇 ☝️ 🫵 👍 👎 ✊ 👊 🤛 🤜 👏 🙌 🫶 👐 🤲 🤝 🙏 ✍️ 💅 🤳 💪 🦵 🦶 👂 🦻 👃 🧠 🫀 🫁 🦷 🦴 👀 👁️ 👅 👄 🫦 🧑‍💻 👨‍💻 👩‍💻 🧑‍🎓 👨‍🎓 👩‍🎓 🧑‍🏫 👩‍🏫 👨‍🏫 🧑‍🔬 👩‍🔬 👨‍🔬 🙋 🙋‍♂️ 🙋‍♀️ 🤷 🤷‍♂️ 🤷‍♀️ 🤦 🤦‍♂️ 🤦‍♀️ 🙇 💁 🙆 🙅 🧘 🏃 🚶 💃 🕺 👯' },
  { id: 'hearts', label: 'Hearts & Symbols', icon: '❤️', list: '❤️ 🩷 🧡 💛 💚 💙 🩵 💜 🤎 🖤 🩶 🤍 💔 ❤️‍🔥 ❤️‍🩹 ❣️ 💕 💞 💓 💗 💖 💘 💝 💟 💌 💯 💢 💥 💫 💦 💨 🕳️ 💤 ✨ ⭐ 🌟 ⚡ 🔥 ☄️ 🌈 🎉 🎊 🎈 🎁 🏆 🥇 🥈 🥉 🎯 ✅ ☑️ ✔️ ❌ ❎ ❓ ❕ ❗ ⁉️ ‼️ 💡 🎶 🎵 🔔 🔕 💬 💭 🗯️ ♠️ ♥️ ♦️ ♣️ ♾️' },
  { id: 'study', label: 'Study & Work', icon: '📚', list: '📚 📖 📕 📗 📘 📙 📓 📔 📒 📑 🔖 📝 ✏️ 🖊️ 🖋️ 🖌️ 🖍️ 📎 🖇️ 📌 📍 📏 📐 ✂️ 🗂️ 📁 📂 🗃️ 🗒️ 🗓️ 📅 📆 ⏰ ⏱️ ⏲️ ⏳ ⌛ 🕒 💻 🖥️ ⌨️ 🖱️ 🖨️ 💾 💿 📀 📱 📲 📞 ☎️ 🔌 🔋 🪫 🧮 🔬 🔭 🧪 🧫 🧬 📡 🎓 🏫 🏛️ 📊 📈 📉 📰 🗞️ 🔍 🔎 🔑 🗝️ 🔒 🔓 🔐 🛠️ ⚙️ 🔧 🔨 🧰 🧩 🌐' },
  { id: 'nature', label: 'Nature & Animals', icon: '🌿', list: '🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐻‍❄️ 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🙈 🙉 🙊 🐔 🐧 🐦 🐤 🐣 🐥 🦆 🦅 🦉 🦇 🐺 🐗 🐴 🦄 🐝 🪱 🐛 🦋 🐌 🐞 🐜 🪲 🪳 🐢 🐍 🦎 🦖 🦕 🐙 🦑 🦐 🦀 🐡 🐠 🐟 🐬 🐳 🐋 🦈 🦭 🐊 🐅 🐆 🦓 🦍 🐘 🦣 🦒 🦘 🐈 🐕 🦜 🦚 🦩 🦢 🕊️ 🐇 🐿️ 🦔 🌸 🌼 🌻 🌺 🌹 🥀 🌷 🪷 🌱 🪴 🌿 ☘️ 🍀 🌲 🌳 🌴 🌵 🍁 🍂 🍃 🌾 🌎 🌍 🌏 🌕 🌖 🌗 🌘 🌑 🌙 ⭐ ☀️ 🌤️ ⛅ 🌥️ ☁️ 🌦️ 🌧️ ⛈️ 🌩️ 🌨️ ❄️ ☃️ 🌬️ ☔ 🌊 🫧' },
  { id: 'food', label: 'Food & Drink', icon: '🍕', list: '🍏 🍎 🍐 🍊 🍋 🍌 🍉 🍇 🍓 🫐 🍈 🍒 🍑 🥭 🍍 🥥 🥝 🍅 🍆 🥑 🥦 🥬 🥒 🌶️ 🫑 🌽 🥕 🧄 🧅 🥔 🍠 🥐 🥯 🍞 🥖 🥨 🧀 🥚 🍳 🧈 🥞 🧇 🥓 🥩 🍗 🍖 🌭 🍔 🍟 🍕 🫓 🥪 🌮 🌯 🫔 🥙 🧆 🥗 🥘 🍝 🍜 🍲 🍛 🍣 🍱 🥟 🍤 🍙 🍚 🍘 🍥 🥠 🍢 🍡 🍧 🍨 🍦 🥧 🧁 🍰 🎂 🍮 🍭 🍬 🍫 🍿 🍩 🍪 🌰 🥜 🍯 🥛 🍼 ☕ 🫖 🍵 🧃 🥤 🧋 🍶 🍺 🍻 🥂 🍷 🥃 🍸 🍹 🧉 🧊' },
  { id: 'activity', label: 'Travel & Activity', icon: '⚽', list: '⚽ 🏀 🏈 ⚾ 🥎 🎾 🏐 🏉 🥏 🎱 🪀 🏓 🏸 🏒 🥍 🏏 ⛳ 🪁 🏹 🎣 🤿 🥊 🥋 🎽 🛹 🛼 ⛸️ ⛷️ 🏂 🏋️ 🤸 ⛹️ 🏊 🚴 🏆 🥇 🎮 🕹️ 🎲 ♟️ 🎳 🎸 🎹 🥁 🎷 🎺 🎻 🪕 🎧 🎤 🎬 🎭 🎨 🚗 🚕 🚙 🚌 🚎 🏎️ 🚓 🚑 🚒 🚐 🚚 🚲 🛴 🛵 🏍️ 🚂 🚆 🚇 🚊 ✈️ 🛫 🛬 🚀 🛸 🚁 ⛵ 🚤 🚢 🏠 🏡 🏢 🏥 🏦 🏨 🏖️ 🏝️ 🏜️ 🌋 ⛰️ 🏔️ 🏕️ 🎡 🎢 🎠 🗽 🗼 🗿' },
];
const RECENT_KEY = 'sp-recent-emoji';
const split = (s: string) => Array.from(new Set(s.split(' ').filter(Boolean)));

function readRecent(): string[] {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]').slice(0, 16); } catch { return []; }
}

export function EmojiPicker({
  onPick,
  className = '',
  disabled = false,
}: {
  onPick: (emoji: string) => void;
  className?: string;
  disabled?: boolean;
}) {
  const [tab, setTab] = useState(SETS[0].id);
  const [recent, setRecent] = useState<string[]>(readRecent);
  const set = SETS.find((s) => s.id === tab) || SETS[0];
  const list = useMemo(() => split(set.list), [set]);

  const pick = (e: string) => {
    if (disabled) return;
    onPick(e);
    const next = [e, ...recent.filter((x) => x !== e)].slice(0, 16);
    setRecent(next);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* private mode: ignore */ }
  };

  return (
    <div className={`m-emoji${className ? ` ${className}` : ''}`} role="dialog" aria-label="Emoji keyboard">
      <div className="m-emoji__tabs" role="tablist">
        {SETS.map((s) => (
          <button key={s.id} type="button" role="tab" aria-selected={tab === s.id} aria-label={s.label} title={s.label}
            className={tab === s.id ? 'on' : ''} onClick={() => setTab(s.id)}>{s.icon}</button>
        ))}
      </div>
      {recent.length > 0 && (
        <>
          <div className="m-emoji__label">Recently used</div>
          <div className="m-emoji__grid m-emoji__grid--recent">
            {recent.map((e) => <button key={'r' + e} type="button" disabled={disabled} onClick={() => pick(e)} aria-label={e}>{e}</button>)}
          </div>
        </>
      )}
      <div className="m-emoji__label">{set.label}</div>
      <div className="m-emoji__grid">
        {list.map((e) => <button key={e} type="button" disabled={disabled} onClick={() => pick(e)} aria-label={e}>{e}</button>)}
      </div>
    </div>
  );
}