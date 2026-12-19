import { useState, useRef } from "react";
import useAxiosPrivate from "../hooks/useAxiosPrivate";
import axios from "axios";
import { useToast, ToastContainer } from "../hooks/useToast";
import { useNavigate } from "react-router";

const UploadImage = () => {
  const fileInputRef = useRef();
  const [files, setFiles] = useState(null);
  const abortRef = useRef(null);
  const [isUploading, setUploading] = useState(false);
  const { toasts, showToast } = useToast();
  const navigate = useNavigate();

  const axiosPrivate = useAxiosPrivate();

  const handleDrop = (event) => {
    event.preventDefault();
    if (isUploading) return;
    // [WHY]: Storing event.dataTransfer.files[0] sets a single File instead of a FileList,
    //        causing Array.from(files) in handleSubmit to evaluate to [].
    // [HOW]: Keep the full FileList from dataTransfer.files, matching handleFileChange.
    // [INVARIANTS/WHEN]: `files` is always a FileList (or null), safe for Array.from(files).
    const droppedFiles = event.dataTransfer.files;
    if (droppedFiles && droppedFiles.length > 0) {
      setFiles(droppedFiles);
    }
  };

  const handleDragOver = (event) => {
    event.preventDefault();
  };

  const handleClick = () => {
    if (isUploading) return;
    fileInputRef.current.click();
  };

  const handleFileChange = (event) => {
    const files = event.target.files;
    setFiles(files);
  };

  const handleSubmit = async () => {
    if (isUploading || !files || files.length === 0) return;

    const selectedFiles = Array.from(files);
    try {
      setUploading(true);
      const abortController = new AbortController();
      abortRef.current = abortController;

      await Promise.all(
        selectedFiles.map(async (file) => {
          const { data } = await axiosPrivate.post(
            "/image/upload-url",
            {
              contentType: file.type || "image/jpeg",
              sizeBytes: file.size,
            },
            { signal: abortController.signal },
          );

          await axios.put(data.uploadUrl, file, {
            headers: { "Content-Type": file.type || "image/jpeg" },
            signal: abortController.signal,
          });

          await axiosPrivate.post(
            "/image/confirm-upload",
            { imageKey: data.imageKey },
            { signal: abortController.signal },
          );
        }),
      );

      showToast(`Successfully uploaded ${selectedFiles.length} image(s)!`, "success");
      setFiles(null);
      setTimeout(() => navigate("/images"), 1500);
    } catch (err) {
      if (axios.isCancel(err)) {
        return;
      }
      const errorMsg = err.response?.data?.message || "Upload failed";
      showToast(errorMsg, "error");
      console.error(err);
    } finally {
      abortRef.current = null;
      setUploading(false);
    }
  };

  const handleCancel = async () => {
    abortRef.current?.abort();
    setUploading(false);
  };

  return (
    <div className="flex items-center justify-center h-full flex-col">
      <p className="text-xl text-bold m-2">Upload File</p>
      <div
        onDrop={handleDrop}
        onDragOver={handleDragOver}
        onClick={handleClick}
        className="flex items-center justify-center w-1/2 h-1/2 border-2"
      >
        Drop file here or click
      </div>

      <input
        type="file"
        accept="image/*"
        ref={fileInputRef}
        onChange={handleFileChange}
        style={{ display: "none" }}
        multiple
      />

      {files &&
        Array.from(files).map((file, index) => {
          return <p key={index}>{"File: " + file.name}</p>;
        })}

      <div className="flex w-1/2 gap-5">
        <button
          className="w-full p-2 border-2 my-2 disabled:border-gray-400 disabled:text-gray-400 disabled:bg-gray-100 disabled:cursor-not-allowed"
          onClick={handleSubmit}
          disabled={!files || isUploading}
        >
          {isUploading ? "Uploading..." : "Upload"}
        </button>
        <button
          className="w-full p-2 border-2 my-2 border-red-600 text-red-600 disabled:border-red-300 disabled:text-red-400 disabled:bg-red-100 disabled:cursor-not-allowed"
          onClick={handleCancel}
          disabled={!isUploading}
        >
          Cancel
        </button>
      </div>
      <ToastContainer toasts={toasts} />
    </div>
  );
};

export default UploadImage;
