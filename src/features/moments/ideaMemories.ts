import { IDEAS } from "./ideas";

type Evidence = { title: string; text?: string; date: string; idea?: number; archivedAt?: string | null; photos?: readonly string[] };
export type IdeaMemories<T> = { completed: T[]; related: T[] };

function normalize(value: string) {
  return value.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replace(/[’']/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

const cards = IDEAS.map(({ number, text }) => ({ number, canonical: text.map(normalize) }));
const hasPhrase = (text: string, phrase: string) => /\p{Script=Han}/u.test(phrase) ? text.includes(phrase) : ` ${text} `.includes(` ${phrase} `);

// Earlier memories often use a shorter activity name or the name of the actual venue. Keep modifiers
// that distinguish the card: a beach does not establish a sunset, and a theme park does not establish a ride.
const activities: Partial<Record<number, RegExp>> = {
  1: /(?:海边|海滩|沙滩).{0,24}(?:日落|夕阳)|(?:日落|夕阳).{0,24}(?:海边|海滩|沙滩)|\b(?:sunset.{0,35}beach|beach.{0,35}sunset|atardecer.{0,35}playa)\b/u,
  2: /(?:早起|清晨|凌晨|一大早).{0,20}日出|\b(?:early.{0,28}sunrise|sunrise.{0,28}early|madrug\w*.{0,25}amanecer)\b/u,
  3: /(?:第一次|没去过).{0,18}(?:徒步|爬山)|\b(?:first hike on|hiked a new trail|first time hiking|primera caminata por)\b/u,
  4: /(?:公园.{0,20}野餐|野餐.{0,18}公园)|\b(?:picnic.{0,35}park|park.{0,25}picnic|picnic.{0,35}parque|parque.{0,25}picnic)\b/u,
  5: /骑车兜风|骑自行车|一起骑行|\b(?:bike ride|bicycle ride|cycling together|paseo en bici)\b/u,
  6: /(?:湖上|湖里).{0,15}划船|\b(?:row(?:ed|ing)?.{0,24}lake|remo.{0,24}lago)\b/u,
  7: /放.{0,8}风筝|\b(?:kite flying|flew a kite|volamos una cometa)\b/u,
  8: /(?:露营|扎营).{0,12}(?:一晚|过夜)|\b(?:camped overnight|overnight camping|acampamos una noche)\b/u,
  9: /(?:一起看星星|观星)|\b(?:stargazing|star gazing|observacion de estrellas)\b/u,
  11: /堆.{0,6}雪人|\b(?:built a snowman|hicimos un muneco de nieve)\b/u,
  12: /赏樱|赏红叶|看.{0,6}樱花|\b(?:cherry blossom viewing|saw the cherry blossoms|vimos los cerezos)\b/u,
  13: /饭后.{0,12}散步|晚餐后.{0,12}散步|\b(?:walk after dinner|after dinner walk|paseamos despues de cenar)\b/u,
  17: /拼完.{0,12}拼图|拼好.{0,12}拼图|\b(?:finished a jigsaw|completed our puzzle|terminamos el rompecabezas)\b/u,
  19: /游戏.{0,12}通关|\b(?:beat the game together|finished the game together|completamos el videojuego)\b/u,
  23: /家.{0,16}烛光晚餐|烛光晚餐.{0,12}家|\b(?:candlelit dinner at home|candlelight dinner at home|cena con velas en casa)\b/u,
  27: /火锅|\b(?:hot pot|hotpot|shabu shabu)\b/u,
  29: /一起烤.{0,9}蛋糕|一起做.{0,9}蛋糕|\b(?:baked a cake together|cake baking together|horneamos un pastel juntos)\b/u,
  33: /早午餐|\b(?:brunch)\b/u,
  35: /品酒|咖啡品鉴|\b(?:wine tasting|coffee tasting|cata de vino|cata de cafe)\b/u,
  39: /博物馆|美术馆|\b(?:museum|museo)\b/u,
  40: /动物园|水族馆|海洋馆|\b(?:zoo|aquarium|acuario|zoologico)\b/u,
  41: /书店.{0,14}(?:下午|半天)|(?:下午|半天).{0,14}书店|\b(?:afternoon.{0,25}bookstore|bookstore.{0,20}afternoon|tarde.{0,25}libreria)\b/u,
  42: /(?:坐|乘|玩).{0,10}过山车|\b(?:rode.{0,18}roller coaster|roller coaster ride|montamos.{0,18}montana rusa)\b/u,
  43: /(?:坐|乘|上).{0,10}摩天轮|\b(?:rode.{0,18}ferris wheel|ferris wheel ride|subimos.{0,18}noria)\b/u,
  44: /(?:唱了一晚|唱到打烊|通宵).{0,14}(?:ktv|卡拉ok|歌)|(?:ktv|卡拉ok).{0,12}(?:唱了一晚|唱到打烊|通宵)|\b(?:karaoke all night|all night at karaoke|karaoke toda la noche)\b/u,
  45: /演唱会|音乐节|\b(?:concert|music festival|concierto|festival de musica)\b/u,
  46: /(?:现场看|现场观看).{0,18}(?:比赛|球赛)|\b(?:watched a live game|at the stadium for the game|vimos un partido en vivo)\b/u,
  47: /看.{0,10}脱口秀|\b(?:stand up show|comedy show|show de comedia)\b/u,
  51: /猫咖|狗咖|\b(?:cat cafe|dog cafe|cafe de gatos|cafe de perros)\b/u,
  52: /自驾游|公路旅行|\b(?:road trip|viaje por carretera|viaje en coche)\b/u,
  54: /(?:坐|乘|搭).{0,10}热气球|\b(?:hot air balloon ride|rode in a hot air balloon|subimos en globo aerostatico)\b/u,
  55: /攀岩馆|室内攀岩|\b(?:climbing gym|indoor climbing|rocodromo)\b/u,
  56: /滑雪|单板滑雪|\b(?:skiing|skied|snowboarding|esquiamos)\b/u,
  57: /卡丁车|\b(?:go karts?|go karting|karting)\b/u,
  58: /(?:激流漂流|一起漂流)|\b(?:white water rafting|whitewater rafting|hicimos rafting)\b/u,
  59: /密室逃脱|玩.{0,8}鬼屋|\b(?:escape room|haunted house|casa del terror)\b/u,
  61: /泡.{0,10}温泉|\b(?:soaked in.{0,14}hot springs|hot springs soak|nos banamos en aguas termales)\b/u,
  64: /做陶艺|陶艺课|拉坯|\b(?:pottery class|made pottery|hicimos ceramica)\b/u,
  65: /情侣写真|情侣摄影|\b(?:couples photo shoot|couples photoshoot|sesion de fotos en pareja)\b/u,
  69: /录.{0,8}一首歌|\b(?:recorded a song together|grabamos una cancion juntos)\b/u,
  70: /一起当志愿者|一起做志愿者|\b(?:volunteered together|hicimos voluntariado juntos)\b/u,
  74: /一起领养|一起收养|\b(?:adopted a pet together|adoptamos una mascota juntos)\b/u,
  78: /庆祝.{0,10}纪念日|纪念日庆祝|\b(?:celebrated our anniversary|anniversary celebration|celebramos nuestro aniversario)\b/u,
  79: /穿.{0,10}情侣装|\b(?:went out in matching outfits|salimos con ropa a juego)\b/u,
  80: /跳.{0,8}慢舞|\b(?:slow danced together|bailamos una lenta juntos)\b/u,
  83: /参加.{0,8}婚礼|\b(?:attended a wedding|went to a wedding together|fuimos juntos a una boda)\b/u,
  87: /看.{0,10}(?:烟花|焰火)|\b(?:fireworks show|watched fireworks|vimos fuegos artificiales)\b/u,
};

const venues: Partial<Record<number, RegExp>> = {
  1: /海边|海滩|沙滩|\b(?:beach|playa)\b/u,
  4: /公园|\b(?:park|parque)\b/u,
  8: /营地|露营地|\b(?:campground|campsite|campamento)\b/u,
  41: /书店|\b(?:bookstore|bookshop|libreria)\b/u,
  42: /游乐园|迪士尼|环球影城|\b(?:disneyland|magic kingdom|theme park|universal studios|parque tematico)\b/u,
  43: /摩天轮|\b(?:ferris wheel|noria|london eye)\b/u,
  44: /ktv|卡拉ok|\bkaraoke\b/u,
  54: /热气球|\b(?:hot air balloon|globo aerostatico)\b/u,
  61: /温泉|\b(?:hot springs|aguas termales)\b/u,
};

const plannedOrDenied = /(?:没去|还没|没能|没有去|没看|没做|没坐|没玩|打算|想去|想要|想一起|下次|明天|计划|准备去|准备做|拟去|如果|取消|下周|以后去|还没有|没有看|没有坐|能不能|要不要)|\b(?:plan(?:s|ned|ning)? to|planned|plan for|plans for|want(?:s|ed)? to|would like|hope to|looking forward|will visit|will go|well go|going to|next week|next time|tomorrow|upcoming|can we|should we|if we|didnt|did not|never went|missed|cancel(?:led|ed)|queremos|vamos a|planeamos|planear|proxima vez|manana|no fuimos|no visitamos|no vimos|no pudimos|cancelado)\b/u;
const clauses = (value: string) => (value.match(/[^。！？!?;；\n.]+[?？]?/g) || [])
  .filter((part) => !/[?？]$/.test(part))
  .map(normalize)
  .filter(Boolean);
// Generic venue words in a caption can refer to a neighboring place rather than the shared activity.
const venueActivities = new Set([27, 33, 39, 40, 45, 51, 55, 56, 57, 59]);
const visited = /(?:去过|去看了|去吃了|逛了|在.{0,25}(?:吃了|玩了|参观了)|参观了|去了|看了|吃了)|\b(?:visited|went to|had|attended|ate|skied|fuimos|visitamos|comimos|asistimos|esquiamos)\b/u;
const blocked = (parts: string[]) => parts.some((part) => plannedOrDenied.test(part));

/** Work solely with the caller's already-authorized shared Moments album. Derive links from the present
 * records so both partners see the same evidence and edited/removed memories stop counting immediately. */
export function matchIdeaMemories<T extends Evidence>(memories: readonly T[], today: string) {
  const result = new Map<number, IdeaMemories<T>>();
  for (const memory of memories) {
    if (memory.archivedAt || !memory.date || memory.date > today) continue;
    const title = clauses(memory.title);
    const notes = clauses(memory.text || "");
    function link(number: number, kind: "completed" | "related") {
      const matches = result.get(number) || { completed: [], related: [] };
      matches[kind].push(memory);
      result.set(number, matches);
    }
    if (memory.idea && Number.isInteger(memory.idea) && memory.idea >= 1 && memory.idea <= 100) {
      link(memory.idea, "completed");
      continue;
    }
    // A qualified memory can describe the next trip in another sentence. Evaluate the title
    // and each note separately, but don't infer anything from a record titled as a plan.
    if (/[?？]\s*$/.test(memory.title)) continue;
    const titleIsPlan = blocked(title);
    const confirmedNotes = titleIsPlan ? [] : notes.filter((note) => !plannedOrDenied.test(note));
    for (const { number, canonical } of cards) {
      const activity = activities[number];
      const exact = (part: string) => canonical.some((phrase) => hasPhrase(part, phrase));
      const described = confirmedNotes.some((part) => exact(part) || (activity?.test(part) && (!venueActivities.has(number) || visited.test(part))));
      // If the notes qualify the activity as a plan or say it didn't happen, the title alone is not sufficient.
      const qualified = notes.some((part) => plannedOrDenied.test(part) && (exact(part) || activity?.test(part)));
      // A card can itself be about planning something, or name a place they've never been to before.
      const cardTitle = title.length === 1 && canonical.includes(title[0]);
      const named = !qualified && (cardTitle || (!titleIsPlan && title.some((part) => exact(part) || activity?.test(part))));
      if (described || named) {
        link(number, "completed");
      } else if (!titleIsPlan && memory.photos?.length && title.some((part) => venues[number]?.test(part))) {
        link(number, "related");
      }
    }
  }
  for (const list of result.values()) {
    list.completed.sort((a, b) => b.date.localeCompare(a.date));
    list.related.sort((a, b) => b.date.localeCompare(a.date));
  }
  return result;
}
