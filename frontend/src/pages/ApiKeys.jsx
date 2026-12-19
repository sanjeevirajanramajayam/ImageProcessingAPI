import { useEffect, useState } from "react";
import useAxiosPrivate from "../hooks/useAxiosPrivate";
import { ToastContainer, useToast } from "../hooks/useToast";

const ApiKeys = () => {
  const axiosPrivate = useAxiosPrivate();
  const { toasts, showToast } = useToast();
  const [apiKeys, setApiKeys] = useState([]);
  const [name, setName] = useState("");
  const [newKey, setNewKey] = useState(null);
  const [loading, setLoading] = useState(true);

  const loadKeys = async () => {
    try {
      const res = await axiosPrivate.get("/api-keys");
      setApiKeys(res.data.apiKeys || []);
    } catch {
      showToast("Failed to load API keys", "error");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadKeys();
  }, []);

  const handleCreate = async (e) => {
    e.preventDefault();
    try {
      const res = await axiosPrivate.post("/api-keys", {
        name: name.trim() || "Default Key",
      });
      setNewKey(res.data);
      setName("");
      showToast("API key created — copy your signingSecret now!", "success");
      await loadKeys();
    } catch {
      showToast("Failed to create API key", "error");
    }
  };

  const handleRevoke = async (id) => {
    try {
      await axiosPrivate.delete(`/api-keys/${id}`);
      showToast("API key revoked", "info");
      if (newKey?.id === id) setNewKey(null);
      await loadKeys();
    } catch {
      showToast("Failed to revoke API key", "error");
    }
  };

  return (
    <div className="mx-auto max-w-3xl p-6">
      <h1 className="mb-2 text-2xl font-bold">API Keys (Node.js SDK)</h1>
      <p className="mb-6 text-sm text-gray-600">
        Generate per-client credentials for <code>image-processing-api-sdk</code>. Each key has its own HMAC signing secret.
      </p>

      <form onSubmit={handleCreate} className="mb-6 flex gap-2">
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Key label (e.g. Production Storefront)"
          className="flex-1 rounded border px-3 py-2 text-sm"
        />
        <button
          type="submit"
          className="rounded bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
        >
          Generate Key
        </button>
      </form>

      {newKey && (
        <div className="mb-6 rounded border border-amber-300 bg-amber-50 p-4 text-sm">
          <p className="mb-2 font-semibold text-amber-900">
            Save your signingSecret now — it will not be shown again:
          </p>
          <div className="space-y-1 font-mono text-xs break-all">
            <div>
              <strong>apiKey:</strong> {newKey.apiKey}
            </div>
            <div>
              <strong>signingSecret:</strong> {newKey.signingSecret}
            </div>
          </div>
        </div>
      )}

      {loading ? (
        <p className="text-sm text-gray-500">Loading keys...</p>
      ) : apiKeys.length === 0 ? (
        <p className="text-sm text-gray-500">No API keys created yet.</p>
      ) : (
        <div className="divide-y rounded border">
          {apiKeys.map((k) => (
            <div key={k.id} className="flex items-center justify-between p-4">
              <div>
                <div className="font-medium">{k.name}</div>
                <div className="font-mono text-xs text-gray-600">{k.apiKey}</div>
              </div>
              <button
                onClick={() => handleRevoke(k.id)}
                className="rounded border border-red-300 px-3 py-1 text-xs text-red-600 hover:bg-red-50"
              >
                Revoke
              </button>
            </div>
          ))}
        </div>
      )}

      <ToastContainer toasts={toasts} />
    </div>
  );
};

export default ApiKeys;
