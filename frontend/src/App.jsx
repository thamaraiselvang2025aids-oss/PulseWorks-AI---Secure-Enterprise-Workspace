import { useState } from "react";

export default function App() {
  const [file, setFile] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState(null);
  const [sourceFilter, setSourceFilter] = useState("");
  const [messages, setMessages] = useState([]);
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);

  async function handleUpload(e) {
    e.preventDefault();
    if (!file) return;

    setUploading(true);
    setUploadStatus(null);
    const formData = new FormData();
    formData.append("pdf", file);

    try {
      const res = await fetch("/api/upload", {
        method: "POST",
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Upload failed");

      setUploadStatus({
        type: "success",
        text: `Indexed "${data.filename}" (${data.numPages} pages, ${data.insertedCount} chunks stored in Atlas).`,
      });
      setFile(null);
    } catch (err) {
      setUploadStatus({ type: "error", text: err.message });
    } finally {
      setUploading(false);
    }
  }

  async function handleAsk(e) {
    e.preventDefault();
    const trimmed = question.trim();
    if (!trimmed || asking) return;

    const userMsg = { role: "user", content: trimmed };
    setMessages((prev) => [...prev, userMsg]);
    setQuestion("");
    setAsking(true);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: trimmed,
          topK: 5,
          sourceFilter: sourceFilter.trim() || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to get answer");

      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content: data.answer,
          sources: data.sources || [],
        },
      ]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: `Error: ${err.message}`, sources: [] },
      ]);
    } finally {
      setAsking(false);
    }
  }

  return (
    <div className="layout">
      <aside className="sidebar">
        <h1>📄 AI PDF Chat Bot</h1>
        <p className="subtitle">MERN + MongoDB Atlas Vector Search</p>

        <form onSubmit={handleUpload} className="upload-box">
          <label className="label">1. Upload PDF</label>
          <input
            type="file"
            accept="application/pdf"
            onChange={(e) => setFile(e.target.files?.[0] || null)}
          />
          <button type="submit" disabled={!file || uploading}>
            {uploading ? "Processing & Storing..." : "Process & Store in Atlas"}
          </button>
        </form>

        {uploadStatus && (
          <div className={`status ${uploadStatus.type}`}>{uploadStatus.text}</div>
        )}

        <div className="filter-box">
          <label className="label">Filter by PDF filename (optional)</label>
          <input
            type="text"
            placeholder="e.g. report.pdf"
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}
          />
        </div>
      </aside>

      <main className="chat-container">
        <div className="messages">
          {messages.length === 0 && (
            <div className="empty-state">
              Upload a PDF on the left, then ask any question about its contents.
            </div>
          )}

          {messages.map((msg, i) => (
            <div key={i} className={`message ${msg.role}`}>
              <div className="role-tag">{msg.role === "user" ? "You" : "AI Assistant"}</div>
              <div className="content">{msg.content}</div>

              {msg.sources && msg.sources.length > 0 && (
                <details className="sources">
                  <summary>📚 Sources ({msg.sources.length} chunks retrieved)</summary>
                  <div className="source-list">
                    {msg.sources.map((src, idx) => (
                      <div key={idx} className="source-item">
                        <div className="source-meta">
                          <strong>Source {idx + 1}:</strong> {src.source} (Chunk{" "}
                          {src.chunkIndex + 1})
                          {typeof src.score === "number" && (
                            <span className="score">Score: {src.score.toFixed(4)}</span>
                          )}
                        </div>
                        <p className="source-text">{src.text}</p>
                      </div>
                    ))}
                  </div>
                </details>
              )}
            </div>
          ))}

          {asking && (
            <div className="message assistant">
              <div className="role-tag">AI Assistant</div>
              <div className="content">Searching Atlas & generating answer...</div>
            </div>
          )}
        </div>

        <form onSubmit={handleAsk} className="chat-input">
          <input
            type="text"
            placeholder="Ask a question about your PDFs..."
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            disabled={asking}
          />
          <button type="submit" disabled={!question.trim() || asking}>
            Send
          </button>
        </form>
      </main>
    </div>
  );
}
