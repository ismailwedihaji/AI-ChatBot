# 🤖 AI Chatbot - Next.js + Groq API

A full-stack multimodal chatbot built with **Next.js 14 (App Router)** and **Tailwind CSS**, powered by the **Groq API**. It includes lightweight document retrieval and direct image input.

## 🚀 Live Demo

Try out the chatbot live at: [https://ai-chat-bot-eight-alpha.vercel.app/](https://ai-chat-bot-eight-alpha.vercel.app/)

## ✨ Features

- 💬 **Real-time chat interface** with user and AI messages
- 🎨 **Light and dark themes** with a simple responsive layout
- 📱 **Responsive design** that works on mobile and desktop
- 💾 **Persistent chat history and attachments** stored in the browser's IndexedDB
- 📚 **Lightweight RAG-style retrieval** for PDFs and text files
- 🖼️ **Multimodal support** with vision-ready image attachments
- ⚡ **Lightning-fast responses** powered by Groq's optimized inference
- 🌙 **Dark and light mode support**
- ⏹️ **Streaming responses** with a stop button
- ⌨️ **Keyboard shortcuts** (Enter to send, Shift+Enter for new line)
- 🔄 **Auto-scroll** to latest messages
- 🎯 **Error handling** with user-friendly messages
- 📝 **Markdown support** for AI responses

## 🚀 Prerequisites

Before running this application, make sure you have:

1. **Node.js** (v18 or higher) installed
2. **A Groq API Key** (free tier available at [console.groq.com](https://console.groq.com))

### Environment variables

Add the following to your `.env.local` file:

```env
GROQ_API_KEY=your_groq_api_key_here
GROQ_TEXT_MODEL=openai/gpt-oss-20b
GROQ_VISION_MODEL=qwen/qwen3.8-27b
NEXT_PUBLIC_MODEL_PROVIDER=Groq AI
NEXT_PUBLIC_MODEL_NAME=openai/gpt-oss-20b
```

- `GROQ_TEXT_MODEL` and `GROQ_VISION_MODEL` are used by the backend for chat and image requests.
- `NEXT_PUBLIC_MODEL_PROVIDER` is displayed beside the composer, with `NEXT_PUBLIC_MODEL_NAME` in its tooltip. These do not select the backend model; use the server-side model variables.

### Getting a Groq API Key

1. Visit [https://console.groq.com](https://console.groq.com)
2. Sign up for a free account
3. Navigate to the API Keys section
4. Create a new API key
5. Copy the key (you'll need it for the `.env.local` file)

## 📦 Local Installation

1. **Clone the repository** (or navigate to the project directory):
   ```bash
   cd AI-ChatBot
   ```

2. **Install dependencies:**
   ```bash
   npm install
   ```

3. **Create a `.env.local` file** in the root directory and add your Groq API key:
   ```env
   GROQ_API_KEY=your_groq_api_key_here
   ```

4. **Start the development server:**
   ```bash
   npm run dev
   ```

5. **Open your browser:**
   Navigate to [http://localhost:3000](http://localhost:3000)

## 🌐 Deploy to Vercel (Free & Easy!)

### Quick Deploy (Recommended)

1. **Push to GitHub:**
   ```bash
   git init
   git add .
   git commit -m "Initial commit"
   git branch -M main
   git remote add origin https://github.com/YOUR_USERNAME/AI-ChatBot.git
   git push -u origin main
   ```

2. **Deploy on Vercel:**
   - Go to [vercel.com](https://vercel.com)
   - Click "Sign Up" and login with your GitHub account
   - Click "New Project"
   - Import your `AI-ChatBot` repository
   - Add Environment Variable:
     - Name: `GROQ_API_KEY`
     - Value: Your Groq API key
   - Click "Deploy"
   - Done! Your app will be live in ~2 minutes 🎉

### Or use Vercel CLI:
```bash
npm i -g vercel
vercel login
vercel --prod
```

Your chatbot will be live at: `https://your-project-name.vercel.app`

## 🏗️ Project Structure

```
AI-ChatBot/
├── app/
│   ├── api/
│   │   └── chat/
│   │       └── route.ts          # Backend API route for Groq AI
│   │   └── extract/
│   │       └── route.ts          # OCR and text extraction route
│   ├── components/
│   │   ├── ChatMessage.tsx       # Individual message component
│   │   └── LoadingDots.tsx       # Loading animation component
│   ├── globals.css               # Global styles with Tailwind
│   ├── lib/
│   │   └── rag.ts                # Chunking and retrieval helpers
│   ├── layout.tsx                # Root layout
│   └── page.tsx                  # Main chat UI page
├── public/                       # Static assets
├── .env.local                    # Environment variables (GROQ_API_KEY)
├── .gitignore
├── next.config.js                # Next.js configuration
├── package.json                  # Dependencies
├── postcss.config.js             # PostCSS configuration
├── tailwind.config.js            # Tailwind CSS configuration
├── tsconfig.json                 # TypeScript configuration
└── README.md                     # This file
```

## 🔧 How It Works

### Frontend (`app/page.tsx`)
- Built with React functional components and hooks
- Uses `useState` to manage chat messages and loading state
- Reads PDFs and text files in the browser. PDFs use a bundled PDF.js worker and show progress. Pages without selectable text are rendered and sent to the app's OCR endpoint.
- Sends up to three recent images to the vision model, including on follow-up questions. Images are resized in the browser and saved with the conversation in IndexedDB.
- Builds a retrieval context from indexed documents with chunking and relevance ranking
- Sends POST requests to `/api/chat` with user messages and retrieved context
- Displays messages in a scrollable chat interface
- Stores messages, images and indexed documents in IndexedDB; clearing the chat clears the conversation's document context too. Legacy localStorage history is imported.
- Supports markdown rendering for AI responses

### Backend (`app/api/chat/route.ts`)
- Next.js API Route Handler
- Accepts POST requests with chat messages plus optional retrieved context
- Authenticates with Groq API using the API key from environment variables
- Forwards requests to Groq API at `https://api.groq.com/openai/v1/chat/completions`
- Uses model names configured in `GROQ_TEXT_MODEL` and `GROQ_VISION_MODEL`
- Model configuration: temperature 0.7 (0.2 when answering from documents), up to 1024 output tokens for text and 1000 for vision requests
- Streams Groq's server-sent events when requested; non-streaming requests still return `{ "reply": "AI response" }`
- Includes comprehensive error handling

### UI model indicator
- The composer reads `NEXT_PUBLIC_MODEL_PROVIDER` and `NEXT_PUBLIC_MODEL_NAME`; backend model selection is controlled by the server-side environment variables.

### Retrieval Layer (`app/lib/rag.ts`)
- Chunks extracted document text into overlapping passages
- Ranks chunks against the user query using token overlap
- Builds a compact context block that is injected into the chat prompt
- Documents totalling up to 12,000 characters are sent in full with each question. Summaries of larger documents include chunks up to a 20,000-character budget and are explicitly marked incomplete beyond it; there is no multi-pass whole-document summarization.
- PDF chunks include page numbers. Retrieval is keyword-based, so paraphrases and complex multilingual queries can miss relevant passages.

### File Extraction (`app/api/extract/route.ts`)
- OCR for scanned PDF pages and standalone image uploads using Tesseract.js with English and Swedish language data. The first run may download language data and can be slow; OCR quality depends on scan quality.
- Plain text handling for `.txt`, `.md`, `.csv`, and `.json` files
- Returns cleaned text for indexing and retrieval

### Styling
- Tailwind CSS for modern, responsive design
- Neutral light and dark themes

## 🎯 Usage Example

1. Open the app at http://localhost:3000
3. Upload a PDF, image, or text file if you want document-grounded responses
4. Type a message like: **"Summarize this document"** or **"What does the screenshot say?"**
5. Press **Enter** or click **Send**
6. The AI will process your message and respond with markdown-formatted text
7. Chat history is automatically saved in your browser

## 🛠️ Available Scripts

- `npm run dev` - Start development server (http://localhost:3000)
- `npm run build` - Build for production
- `npm start` - Start production server
- `npm run lint` - Run ESLint
- `npm test` - Run retrieval tests

## 🐛 Troubleshooting

### "GROQ_API_KEY is not configured" error
- Make sure you've created a `.env.local` file in the root directory
- Add your Groq API key: `GROQ_API_KEY=your_key_here`
- Restart the development server after adding the key

### "Groq API error" messages
- Verify your API key is valid at [console.groq.com](https://console.groq.com)
- Check if you've exceeded your API rate limit (free tier has limits)
- For a 429 error, wait for the displayed retry time and check your [Groq limits](https://console.groq.com/settings/limits). Image follow-ups resend recent images and consume additional tokens. If a request itself exceeds the limit, use fewer images or a shorter conversation or document.
- Ensure you have an active internet connection

### Network/Connection errors
- Check your internet connection
- Verify Groq API status at [status.groq.com](https://status.groq.com) (if available)
- Check browser console for detailed error messages

### Port 3000 already in use
- Use a different port: `npm run dev -- -p 3001`

## 🎨 Customization

### Change the AI Model
Set `GROQ_TEXT_MODEL` or `GROQ_VISION_MODEL` to a compatible model listed in the [Groq documentation](https://console.groq.com/docs/models).

### Adjust Response Parameters
- **temperature** (0.0-1.0): Lower = more focused, Higher = more creative
- **max_completion_tokens**: Maximum response length (1024 for text, 1000 for vision)

### Improve RAG
If you want stronger retrieval quality, you can replace the current keyword-based ranking with embeddings and a vector database, then feed the top matches into the same chat prompt.

## � Cost & Limits

Groq offers a **generous free tier** with:
- Fast inference speeds (tokens per second)
- Multiple model options
- Rate limits apply (check [console.groq.com](https://console.groq.com) for current limits)

## �📝 License

MIT License - feel free to use this project however you like!

## 🤝 Contributing

Contributions, issues, and feature requests are welcome!

## 🌟 Acknowledgments

- Built with [Next.js](https://nextjs.org/)
- Styled with [Tailwind CSS](https://tailwindcss.com/)
- Powered by [Groq AI](https://groq.com/) - Lightning-fast LLM inference
- Markdown rendering by [react-markdown](https://github.com/remarkjs/react-markdown)

---

**Made with ❤️ using Next.js 14 and Groq AI**

---

**Enjoy chatting with your local AI! 🚀**
