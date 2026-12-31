// Conversations are kept in memory only. This deletes what earlier versions of
// this chatbot saved in the browser; the theme preference is kept.
export function removeStoredConversations() {
  for (const remove of [
    () => localStorage.removeItem('chatHistory'),
    () => localStorage.removeItem('chatKnowledgeBase'),
    () => indexedDB.deleteDatabase('ismail-ai-chat'),
  ]) {
    try {
      remove()
    } catch (error) {
      // Some private modes block storage altogether.
      console.warn('Could not remove saved conversation data:', error)
    }
  }
}
