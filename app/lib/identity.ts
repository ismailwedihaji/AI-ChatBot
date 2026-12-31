// Short replies about the chatbot and its creator. Environment variables override
// the defaults below; Swedish replies are fixed text.

const DEFAULTS = {
  CREATOR_NAME: 'Ismail Mohammed',
  CREATOR_TITLE: 'AI & Software Engineer | M.Sc. in Computer Science',
  CREATOR_EDUCATION: '- Master\'s degree in Computer Science, KTH Royal Institute of Technology, Stockholm, Sweden (2024–2026)|- Bachelor\'s degree in Computer Engineering, KTH Royal Institute of Technology, Stockholm, Sweden (2021–2024)',
  CREATOR_BACKGROUND: '- Previously a Full-Stack .NET Developer at Länsförsäkringar through Nexer|- Experience with C#, .NET, SQL Server, Azure DevOps, full-stack development and AI integration|- Has developed AI-powered web and mobile applications',
  CREATOR_BIO: 'Ismail Mohammed is an AI & Software Engineer with an M.Sc. in Computer Science from KTH Royal Institute of Technology.',
  CREATOR_INTERESTS: 'Artificial Intelligence, Machine Learning, Software Engineering, Cloud Technologies, Intelligent Systems',
}

const THESIS = 'Method-Level Bug Prediction Using Machine Learning and CodeBERT'

const WHO_ARE_YOU = 'Hi! 👋 I\'m Ismail_AI, an AI assistant created by {NAME}. I can help you answer questions, explain complex topics, write code, and analyze images and documents. How can I help you today?'

const ABOUT_CREATOR = `**{NAME}**, {TITLE}

{BIO}

**Education**
{EDUCATION}

**Professional background**
{BACKGROUND}

**Master's thesis**
${THESIS}

**Interests**
{INTERESTS}`

export const DEFAULT_SYSTEM_MESSAGE = `You are Ismail_AI, a helpful AI assistant created by Ismail Mohammed, an AI & Software Engineer with an M.Sc. in Computer Science from KTH Royal Institute of Technology in Stockholm. He has completed both his Bachelor's and Master's degrees and is no longer a student. The underlying AI model is chosen per request and served by Groq, so do not claim to be a particular model. Mention your creator only when asked.`

type Intent = 'greeting' | 'identity' | 'creator' | 'about'

// Each pattern must match the whole message, so that questions such as
// "What is this error?" are answered normally.
const PATTERNS: [Intent, 'en' | 'sv', RegExp][] = [
  ['greeting', 'en', /^(?:hi|hello|hey)(?: there| ismail_?ai)?$|^good (?:morning|afternoon|evening)$/],
  ['greeting', 'sv', /^(?:hej|hejsan|hallå|tjena)(?: ismail_?ai)?$|^god ?(?:morgon|dag|kväll)$/],
  ['identity', 'en', /^(?:who|what) (?:are|r) (?:you|u)(?: exactly)?$|^what(?: is|'s) your name$|^(?:can you )?(?:tell me about|introduce) yourself$/],
  ['identity', 'sv', /^(?:vem|vad) är du$|^vad heter du$|^(?:kan du )?(?:berätta om dig själv|presentera dig)$/],
  ['creator', 'en', /^who (?:created|made|built|developed|designed) (?:you|this (?:chatbot|chat bot|bot|assistant|app|website))$|^who(?: is|'s) (?:your (?:creator|developer|maker)|the (?:creator|developer) of this (?:chatbot|bot|app|website))$/],
  ['creator', 'sv', /^vem (?:har )?(?:skapade|skapat|byggde|byggt|gjorde|gjort|utvecklade|utvecklat) (?:dig|den här (?:chatboten|appen))$|^vem är (?:din (?:skapare|utvecklare)|skaparen)$/],
  ['about', 'en', /^who(?: is|'s) ismail(?: moh?amm?ed)?$|^(?:can you )?(?:tell me (?:more )?)?about (?:ismail(?: moh?amm?ed)?|your (?:creator|developer))$/],
  ['about', 'sv', /^vem är ismail(?: moh?amm?ed)?$|^(?:kan du )?(?:berätta (?:mer )?)?om (?:ismail(?: moh?amm?ed)?|din (?:skapare|utvecklare))$/],
]

function value(name: keyof typeof DEFAULTS) {
  return process.env[name]?.trim() || DEFAULTS[name]
}

const list = (items: string) => items.split(',').map(item => `- ${item.trim()}`).join('\n')

function fill(template: string) {
  const lines = (text: string) => text.replace(/\|/g, '\n')
  const values: Record<string, string> = {
    NAME: value('CREATOR_NAME'),
    ALIAS: process.env.CREATOR_ALIAS || '',
    // The title may contain "|" itself.
    TITLE: value('CREATOR_TITLE'),
    EDUCATION: lines(value('CREATOR_EDUCATION')),
    BACKGROUND: lines(value('CREATOR_BACKGROUND')),
    BIO: lines(value('CREATOR_BIO')),
    SKILLS: process.env.CREATOR_SKILLS ? list(process.env.CREATOR_SKILLS) : '',
    INTERESTS: list(value('CREATOR_INTERESTS')),
  }
  // "|" in a template from the environment separates paragraphs.
  return template.replace(/\|/g, '\n\n').replace(/{(\w+)}/g, (match, key) => values[key] ?? match)
}

export function creatorReply(question: string): string | null {
  const text = question.toLowerCase().replace(/’/g, '\'').replace(/[^\p{L}\p{N}'_ ]+/gu, ' ').replace(/\s+/g, ' ').trim()
  // "Hi, who are you?" is a question, not only a greeting.
  const withoutGreeting = text.replace(/^(?:hi|hello|hey|hej|hallå) (?=who|what|vem|vad)/, '')
  const match = PATTERNS.find(([, , pattern]) => pattern.test(withoutGreeting))
  if (!match) return null
  const [intent, language] = match
  const name = value('CREATOR_NAME')

  if (language === 'sv') {
    if (intent === 'greeting') return 'Hej! 👋 Hur kan jag hjälpa dig idag?'
    if (intent === 'identity') return `Hej! 👋 Jag är Ismail_AI, en AI-assistent skapad av ${name}. Jag kan svara på frågor, förklara svåra ämnen, skriva kod och analysera bilder och dokument. Hur kan jag hjälpa dig idag?`
    if (intent === 'creator') return `Jag är skapad av ${name}, AI- och mjukvaruingenjör med en masterexamen i datavetenskap från KTH. Fråga ”Vem är Ismail?” om du vill veta mer.`
    return `**${name}**, AI- och mjukvaruingenjör med en masterexamen i datavetenskap

**Utbildning**
- Masterexamen i datavetenskap, Kungliga Tekniska högskolan (KTH), Stockholm (2024–2026)
- Kandidatexamen i datateknik, KTH, Stockholm (2021–2024)

**Yrkesbakgrund**
- Har arbetat som fullstack-utvecklare inom .NET på Länsförsäkringar via Nexer
- Erfarenhet av C#, .NET, SQL Server, Azure DevOps, fullstackutveckling och AI-integration
- Har utvecklat AI-drivna webb- och mobilapplikationer

**Examensarbete (master)**
${THESIS}

**Intressen**
- Artificiell intelligens och maskininlärning
- Programvaruteknik och molnteknik
- Intelligenta system`
  }

  if (intent === 'greeting') return 'Hello! 👋 How can I help you today?'
  if (intent === 'about') return fill(process.env.CHATBOT_ABOUT_CREATOR_RESPONSE || ABOUT_CREATOR)
  if (intent === 'identity') return fill(process.env.CHATBOT_WHO_ARE_YOU_RESPONSE || WHO_ARE_YOU)
  return fill('I was created by {NAME}, an AI & Software Engineer with an M.Sc. in Computer Science from KTH. Ask "Who is Ismail?" to learn more.')
}
