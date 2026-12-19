import React, { useEffect, useMemo, useState } from "react";
import { useParams } from "react-router";
import { useNavigate } from "react-router-dom";
import axios from "axios";
import useAxiosPrivate from "../hooks/useAxiosPrivate";
import { API_BASE_URL } from "../api/axios";
import ConfirmDialog from "../components/ConfirmDialog";
import ImageCropper, { getRotatedDimensions } from "../components/ImageCropper";
import { useToast, ToastContainer } from "../hooks/useToast";

const MAX_DIMENSION = 4096;

const ASPECT_PRESETS = [
  { label: "Free", value: null },
  { label: "1:1", value: 1 },
  { label: "16:9", value: 16 / 9 },
  { label: "4:3", value: 4 / 3 },
  { label: "3:2", value: 3 / 2 },
];

const ROTATE_PRESETS = [0, 90, 180, 270];
const SCALE_PRESETS = [0.5, 1, 2];
const FORMAT_OPTIONS = [
  { label: "Original", value: "" },
  { label: "WEBP", value: "webp" },
  { label: "PNG", value: "png" },
  { label: "JPEG", value: "jpeg" },
];

function clampInt(value, min, max) {
  const num = Math.round(Number(value));
  if (!Number.isFinite(num)) return min;
  return Math.max(min, Math.min(max, num));
}

function buildCenteredCrop(boundsW, boundsH, aspect) {
  if (!boundsW || !boundsH) return null;
  let width = Math.max(1, Math.round(boundsW * 0.7));
  let height = Math.max(1, Math.round(boundsH * 0.7));

  if (aspect) {
    if (width / height > aspect) {
      width = Math.max(1, Math.round(height * aspect));
    } else {
      height = Math.max(1, Math.round(width / aspect));
    }
    if (width > boundsW) {
      width = boundsW;
      height = Math.max(1, Math.round(width / aspect));
    }
    if (height > boundsH) {
      height = boundsH;
      width = Math.max(1, Math.round(height * aspect));
    }
  }

  return {
    x: Math.max(0, Math.round((boundsW - width) / 2)),
    y: Math.max(0, Math.round((boundsH - height) / 2)),
    width: Math.min(width, boundsW),
    height: Math.min(height, boundsH),
  };
}

const TransformImage = () => {
  const { id } = useParams();
  const axiosPrivate = useAxiosPrivate();
  const navigate = useNavigate();
  const { toasts, showToast } = useToast();

  const [loading, setLoading] = useState(true);
  const [image, setImage] = useState("");
  const [originalDimensions, setOriginalDimensions] = useState({ width: 0, height: 0 });
  const [resultDimensions, setResultDimensions] = useState({ width: 0, height: 0 });

  // Preview mode: "edit" (Crop/Source), "compare" (Original vs Result), "result" (Result focus)
  const [viewTab, setViewTab] = useState("edit");
  const [transforming, setTransforming] = useState(false);
  const [transformError, setTransformError] = useState("");
  const [transformedImage, setTransformedImage] = useState("");
  const [backendURL, setBackendURL] = useState("");
  const [copied, setCopied] = useState(false);

  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  // Transform state (single source of truth matching backend Rotate -> Crop -> Resize -> Filters -> Format)
  const [rotate, setRotate] = useState(0);
  const [cropEnabled, setCropEnabled] = useState(false);
  const [cropRect, setCropRect] = useState(null);
  const [aspectRatio, setAspectRatio] = useState(null);

  const [scaleFactor, setScaleFactor] = useState(null);
  const [resize, setResize] = useState({ width: "", height: "" });
  const [aspectRatioLock, setAspectRatioLock] = useState(true);

  const [format, setFormat] = useState("");
  const [filters, setFilters] = useState({ grayscale: false, sepia: false });
  const [removeBg, setRemoveBg] = useState(false);

  // Dimensions after rotation (crop operates on this coordinate space)
  const orientedDimensions = useMemo(
    () => getRotatedDimensions(originalDimensions.width, originalDimensions.height, rotate),
    [originalDimensions.width, originalDimensions.height, rotate],
  );

  // Effective dimensions entering Resize (cropped region if active, else oriented source)
  const effectiveDimensions = useMemo(() => {
    if (cropEnabled && cropRect?.width && cropRect?.height) {
      return { width: cropRect.width, height: cropRect.height };
    }
    return orientedDimensions;
  }, [cropEnabled, cropRect, orientedDimensions]);

  // Keep scaleFactor (e.g. 0.5x, 1x, 2x) synced with effectiveDimensions so 2x + Crop never stretches
  useEffect(() => {
    if (scaleFactor == null || !effectiveDimensions.width || !effectiveDimensions.height) return;
    const rawW = Math.round(effectiveDimensions.width * scaleFactor);
    const rawH = Math.round(effectiveDimensions.height * scaleFactor);
    const maxScale = Math.min(1, MAX_DIMENSION / Math.max(rawW, rawH));
    setResize({
      width: Math.max(1, Math.round(rawW * maxScale)),
      height: Math.max(1, Math.round(rawH * maxScale)),
    });
  }, [scaleFactor, effectiveDimensions.width, effectiveDimensions.height]);

  useEffect(() => {
    let isMounted = true;
    const abortController = new AbortController();

    const getImage = async () => {
      try {
        const res = await axiosPrivate.get(`/image/${id}`, {
          signal: abortController.signal,
        });
        if (isMounted) {
          setImage(res?.data?.url || "");
          setLoading(false);
        }
      } catch (err) {
        if (isMounted && !axios.isCancel(err)) {
          console.error("Failed to load image:", err);
          showToast("Failed to load image", "error");
          setLoading(false);
        }
      }
    };

    getImage();
    return () => {
      abortController.abort();
      isMounted = false;
    };
  }, [id, axiosPrivate]);

  // Timeout aligned with backend 120s rembg subprocess limit
  useEffect(() => {
    if (!transforming) return;

    const timeoutMs = removeBg ? 125000 : 30000;
    const timeoutId = setTimeout(() => {
      setTransforming(false);
      setTransformError("Request timed out while waiting for the transformed image.");
      showToast("Transformation timed out. Try smaller dimensions or retry.", "error");
    }, timeoutMs);

    return () => clearTimeout(timeoutId);
  }, [transforming, removeBg, showToast]);

  const handleRotationChange = (nextAngleRaw) => {
    const nextAngle = Number.isFinite(Number(nextAngleRaw)) ? Number(nextAngleRaw) : 0;
    setRotate(nextAngle);
    if (cropEnabled && originalDimensions.width && originalDimensions.height) {
      const nextOriented = getRotatedDimensions(
        originalDimensions.width,
        originalDimensions.height,
        nextAngle,
      );
      setCropRect(buildCenteredCrop(nextOriented.width, nextOriented.height, aspectRatio));
    }
  };

  const toggleCrop = () => {
    if (cropEnabled) {
      setCropEnabled(false);
      setCropRect(null);
      return;
    }
    if (!orientedDimensions.width || !orientedDimensions.height) {
      showToast("Wait for the source image to load first", "error");
      return;
    }
    setCropEnabled(true);
    setCropRect(buildCenteredCrop(orientedDimensions.width, orientedDimensions.height, aspectRatio));
    setViewTab("edit");
  };

  const handleAspectPreset = (nextAspect) => {
    setAspectRatio(nextAspect);
    if (!cropEnabled) {
      if (orientedDimensions.width && orientedDimensions.height) {
        setCropEnabled(true);
        setCropRect(buildCenteredCrop(orientedDimensions.width, orientedDimensions.height, nextAspect));
        setViewTab("edit");
      }
      return;
    }
    if (nextAspect && cropRect && orientedDimensions.width && orientedDimensions.height) {
      const centerX = cropRect.x + cropRect.width / 2;
      const centerY = cropRect.y + cropRect.height / 2;
      let width = cropRect.width;
      let height = Math.max(1, Math.round(width / nextAspect));
      if (height > orientedDimensions.height) {
        height = orientedDimensions.height;
        width = Math.max(1, Math.round(height * nextAspect));
      }
      if (width > orientedDimensions.width) {
        width = orientedDimensions.width;
        height = Math.max(1, Math.round(width / nextAspect));
      }
      const x = clampInt(centerX - width / 2, 0, orientedDimensions.width - width);
      const y = clampInt(centerY - height / 2, 0, orientedDimensions.height - height);
      setCropRect({ x, y, width, height });
    }
  };

  const handleCropInputChange = (field, rawVal) => {
    if (!cropRect || !orientedDimensions.width || !orientedDimensions.height) return;
    const val = rawVal === "" ? 0 : Math.round(Number(rawVal));
    if (!Number.isFinite(val)) return;

    const maxW = orientedDimensions.width;
    const maxH = orientedDimensions.height;
    let next = { ...cropRect };

    if (field === "x") {
      next.x = clampInt(val, 0, Math.max(0, maxW - next.width));
    } else if (field === "y") {
      next.y = clampInt(val, 0, Math.max(0, maxH - next.height));
    } else if (field === "width") {
      next.width = clampInt(val, 1, Math.max(1, maxW - next.x));
      if (aspectRatio) {
        next.height = clampInt(next.width / aspectRatio, 1, Math.max(1, maxH - next.y));
      }
    } else if (field === "height") {
      next.height = clampInt(val, 1, Math.max(1, maxH - next.y));
      if (aspectRatio) {
        next.width = clampInt(next.height * aspectRatio, 1, Math.max(1, maxW - next.x));
      }
    }
    setCropRect(next);
  };

  const handleScaleSelect = (factor) => {
    if (scaleFactor === factor) {
      setScaleFactor(null);
      setResize({ width: "", height: "" });
      return;
    }
    setScaleFactor(factor);
  };

  const handleResizeInput = (axis, rawValue) => {
    setScaleFactor(null);
    if (rawValue === "") {
      setResize((prev) => ({
        ...prev,
        [axis]: "",
        ...(aspectRatioLock ? { width: "", height: "" } : {}),
      }));
      return;
    }

    const parsed = clampInt(rawValue, 1, MAX_DIMENSION);
    if (axis === "width") {
      const nextHeight =
        aspectRatioLock && effectiveDimensions.width
          ? clampInt(
              (parsed * effectiveDimensions.height) / effectiveDimensions.width,
              1,
              MAX_DIMENSION,
            )
          : resize.height;
      setResize({ width: parsed, height: nextHeight });
    } else {
      const nextWidth =
        aspectRatioLock && effectiveDimensions.height
          ? clampInt(
              (parsed * effectiveDimensions.width) / effectiveDimensions.height,
              1,
              MAX_DIMENSION,
            )
          : resize.width;
      setResize({ width: nextWidth, height: parsed });
    }
  };

  const handleResetAll = () => {
    setRotate(0);
    setCropEnabled(false);
    setCropRect(null);
    setAspectRatio(null);
    setScaleFactor(null);
    setResize({ width: "", height: "" });
    setFormat("");
    setFilters({ grayscale: false, sepia: false });
    setRemoveBg(false);
    setTransformError("");
    showToast("Reset all transformation settings", "info");
  };

  const applyTransform = async () => {
    if (resize.width !== "" && (Number(resize.width) < 1 || Number(resize.width) > MAX_DIMENSION)) {
      showToast(`Width must be between 1 and ${MAX_DIMENSION} px`, "error");
      return;
    }
    if (resize.height !== "" && (Number(resize.height) < 1 || Number(resize.height) > MAX_DIMENSION)) {
      showToast(`Height must be between 1 and ${MAX_DIMENSION} px`, "error");
      return;
    }
    if (cropEnabled && (!cropRect || cropRect.width < 1 || cropRect.height < 1)) {
      showToast("Draw or set valid crop dimensions first", "error");
      return;
    }

    const params = new URLSearchParams();
    if (resize.width !== "" && Number(resize.width) > 0) params.append("w", String(resize.width));
    if (resize.height !== "" && Number(resize.height) > 0) params.append("h", String(resize.height));

    if (cropEnabled && cropRect) {
      params.append("crop_w", String(cropRect.width));
      params.append("crop_h", String(cropRect.height));
      params.append("crop_x", String(cropRect.x));
      params.append("crop_y", String(cropRect.y));
    }

    if (Number(rotate) !== 0) params.append("rotate", String(rotate));
    if (format) params.append("format", format);
    if (filters.grayscale) params.append("gray", "true");
    if (filters.sepia) params.append("sepia", "true");
    if (removeBg) params.append("remove_bg", "true");

    const query = params.toString();
    let fullUrl = `${API_BASE_URL}/image/${id}/transform${query ? `?${query}` : ""}`;

    try {
      const signRes = await axiosPrivate.get(
        `/image/${id}/sign-url${query ? `?${query}` : ""}`,
      );
      if (signRes.data?.signedPath) {
        fullUrl = `${API_BASE_URL}${signRes.data.signedPath}`;
      }
    } catch {
      // Fallback to unsigned path when signing endpoint is unavailable
    }

    setBackendURL(fullUrl);
    setTransformError("");
    setResultDimensions({ width: 0, height: 0 });
    setTransforming(true);

    if (viewTab === "edit") {
      setViewTab("compare");
    }

    if (removeBg) {
      try {
        const res = await fetch(fullUrl);
        if (res.status === 202) {
          const job = await res.json();
          const pollPath = job.statusUrl;
          for (let i = 0; i < 60; i++) {
            await new Promise((r) => setTimeout(r, 1500));
            const statusRes = await axiosPrivate.get(pollPath);
            const statusData = statusRes.data;
            if (statusData.status === "completed" && statusData.url) {
              setTransformedImage(statusData.url);
              return;
            }
            if (statusData.status === "failed") {
              setTransforming(false);
              setTransformError(statusData.error || "Background removal failed");
              return;
            }
          }
          setTransforming(false);
          setTransformError("Background removal timed out");
          return;
        }
      } catch {
        // Fall back to direct image tag load
      }
    }

    const separator = fullUrl.includes("?") ? "&" : "?";
    setTransformedImage(`${fullUrl}${separator}t=${Date.now()}`);
  };

  const handleTransformedLoad = (e) => {
    setTransforming(false);
    setTransformError("");
    setResultDimensions({
      width: e.target.naturalWidth,
      height: e.target.naturalHeight,
    });
    showToast("Transformation completed", "success");
  };

  const handleTransformedError = () => {
    setTransforming(false);
    setTransformError("Could not load transformed image. Check parameters and try again.");
    showToast("Failed to load transformed image", "error");
  };

  const handleRetryTransform = () => {
    if (!backendURL) return;
    setTransformError("");
    setTransforming(true);
    const separator = backendURL.includes("?") ? "&" : "?";
    setTransformedImage(`${backendURL}${separator}t=${Date.now()}`);
  };

  const handleCopy = async () => {
    if (!backendURL) return;
    try {
      await navigator.clipboard.writeText(backendURL);
      setCopied(true);
      showToast("Transform URL copied to clipboard", "success");
      setTimeout(() => setCopied(false), 1800);
    } catch {
      showToast("Failed to copy URL", "error");
    }
  };

  const handleDownload = async () => {
    if (!backendURL) return;
    try {
      const response = await fetch(backendURL);
      if (!response.ok) throw new Error("Download failed");
      const blob = await response.blob();
      const ext = blob.type?.split("/")?.[1] || format || "png";
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = `image-${id}-transformed.${ext === "jpeg" ? "jpg" : ext}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(objectUrl);
    } catch {
      window.open(backendURL, "_blank", "noopener,noreferrer");
    }
  };

  const handleConfirmDelete = async () => {
    try {
      setIsDeleting(true);
      await axiosPrivate.delete(`/image/${id}`);
      showToast("Image deleted successfully", "success");
      setShowDeleteConfirm(false);
      setTimeout(() => navigate("/images"), 1000);
    } catch (err) {
      const errorMsg = err.response?.data?.message || "Failed to delete image";
      showToast(errorMsg, "error");
    } finally {
      setIsDeleting(false);
    }
  };

  const pipelineSummary = useMemo(() => {
    const parts = [];
    if (originalDimensions.width) {
      parts.push(`${originalDimensions.width}×${originalDimensions.height}`);
    }
    if (Number(rotate) !== 0) parts.push(`Rotate ${rotate}°`);
    if (cropEnabled && cropRect) parts.push(`Crop ${cropRect.width}×${cropRect.height}`);
    if (resize.width || resize.height) {
      parts.push(
        `Resize ${resize.width || "auto"}×${resize.height || "auto"}${
          scaleFactor ? ` (${scaleFactor}x)` : ""
        }`,
      );
    }
    if (filters.grayscale) parts.push("Grayscale");
    if (filters.sepia) parts.push("Sepia");
    if (removeBg) parts.push("Remove BG");
    if (format) parts.push(format.toUpperCase());
    return parts;
  }, [
    originalDimensions,
    rotate,
    cropEnabled,
    cropRect,
    resize,
    scaleFactor,
    filters,
    removeBg,
    format,
  ]);

  return (
    <div className="flex h-full flex-col bg-slate-50 text-slate-900">
      {/* Top Workbench Bar */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-5 py-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => navigate("/images")}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 transition cursor-pointer"
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75">
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
            </svg>
            Gallery
          </button>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-base font-semibold text-slate-900">Image #{id}</h1>
              {originalDimensions.width > 0 && (
                <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600 tabular-nums">
                  {originalDimensions.width} × {originalDimensions.height} px
                </span>
              )}
            </div>
            {pipelineSummary.length > 1 && (
              <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                {pipelineSummary.join(" → ")}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleResetAll}
            className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 transition cursor-pointer"
          >
            Reset All
          </button>
          <button
            type="button"
            onClick={() => setShowDeleteConfirm(true)}
            disabled={isDeleting}
            className="inline-flex items-center gap-1.5 rounded-md border border-red-200 bg-white px-3 py-1.5 text-sm font-medium text-red-600 hover:bg-red-50 disabled:opacity-50 transition cursor-pointer"
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75">
              <path strokeLinecap="round" strokeLinejoin="round" d="M3 6h18M8 6V4h8v2m-9 0v14a1 1 0 001 1h8a1 1 0 001-1V6" />
            </svg>
            {isDeleting ? "Deleting..." : "Delete"}
          </button>
        </div>
      </header>

      {/* Main Workbench: Stage + Inspector */}
      <div className="flex flex-1 flex-col lg:flex-row min-h-0 overflow-hidden">
        {/* Left/Center Canvas Stage */}
        <section className="flex flex-1 flex-col min-w-0 overflow-y-auto p-5 gap-4">
          {/* View Switcher */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex rounded-lg border border-slate-200 bg-white p-1">
              {[
                { key: "edit", label: cropEnabled ? "Crop Canvas" : "Source" },
                { key: "compare", label: "Compare" },
                { key: "result", label: "Result" },
              ].map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setViewTab(tab.key)}
                  className={`rounded-md px-3 py-1.5 text-sm font-medium transition cursor-pointer ${
                    viewTab === tab.key
                      ? "bg-slate-900 text-white"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {cropEnabled && viewTab === "edit" && (
              <p className="text-xs text-slate-500">
                Drag handles to resize, drag inside to move, or use arrow keys to nudge.
              </p>
            )}
          </div>

          {/* Hidden loader img so natural dimensions stay known even while rotated */}
          {image && (
            <img
              src={image}
              alt=""
              className="hidden"
              onLoad={(e) => {
                setOriginalDimensions({
                  width: e.target.naturalWidth,
                  height: e.target.naturalHeight,
                });
              }}
            />
          )}

          {loading ? (
            <div className="flex flex-1 items-center justify-center rounded-xl border border-slate-200 bg-white p-12">
              <div className="h-8 w-8 animate-spin rounded-full border-2 border-slate-300 border-t-slate-900" />
            </div>
          ) : (
            <div
              className={`grid gap-4 ${
                viewTab === "compare" ? "grid-cols-1 xl:grid-cols-2" : "grid-cols-1"
              }`}
            >
              {/* Source / Interactive Cropper Panel */}
              {(viewTab === "edit" || viewTab === "compare") && (
                <div className="flex flex-col rounded-xl border border-slate-200 bg-white p-4">
                  <div className="mb-3 flex items-center justify-between">
                    <span className="text-sm font-semibold text-slate-800">
                      {cropEnabled ? "Crop Selection" : "Source Image"}
                    </span>
                    {orientedDimensions.width > 0 && (
                      <span className="text-xs text-slate-500 tabular-nums">
                        {orientedDimensions.width} × {orientedDimensions.height} px
                        {Number(rotate) !== 0 ? ` (${rotate}°)` : ""}
                      </span>
                    )}
                  </div>

                  <ImageCropper
                    src={image}
                    naturalDimensions={originalDimensions}
                    rotation={rotate}
                    crop={cropRect}
                    cropEnabled={cropEnabled}
                    aspectRatio={aspectRatio}
                    onChange={setCropRect}
                    onNaturalDimensions={setOriginalDimensions}
                  />
                </div>
              )}

              {/* Transformed Result Panel */}
              {(viewTab === "result" || viewTab === "compare") && (
                <div className="flex flex-col rounded-xl border border-slate-200 bg-white p-4">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-slate-800">
                        Transformed Result
                      </span>
                      {resultDimensions.width > 0 && !transforming && (
                        <span className="rounded bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700 tabular-nums">
                          {resultDimensions.width} × {resultDimensions.height} px
                        </span>
                      )}
                    </div>

                    {backendURL && (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={handleCopy}
                          className="rounded border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 transition cursor-pointer"
                        >
                          {copied ? "Copied" : "Copy URL"}
                        </button>
                        <a
                          href={backendURL}
                          target="_blank"
                          rel="noreferrer"
                          className="rounded border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 transition"
                        >
                          Open
                        </a>
                        <button
                          type="button"
                          onClick={handleDownload}
                          className="rounded border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 transition cursor-pointer"
                        >
                          Download
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="checkerboard-bg relative flex min-h-[340px] max-h-[520px] w-full items-center justify-center overflow-hidden rounded-lg border border-slate-200 p-3">
                    {transforming && (
                      <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-white/85 backdrop-blur-[1px]">
                        <div className="loader" />
                        <p className="text-sm font-medium text-slate-700">
                          {removeBg
                            ? "Removing background with AI..."
                            : "Processing transformation..."}
                        </p>
                      </div>
                    )}

                    {transformError ? (
                      <div className="flex max-w-sm flex-col items-center gap-3 rounded-lg border border-red-200 bg-white p-5 text-center">
                        <p className="text-sm font-medium text-red-700">{transformError}</p>
                        <button
                          type="button"
                          onClick={handleRetryTransform}
                          className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 transition cursor-pointer"
                        >
                          Retry Transform
                        </button>
                      </div>
                    ) : transformedImage ? (
                      <img
                        src={transformedImage}
                        onLoad={handleTransformedLoad}
                        onError={handleTransformedError}
                        alt="Transformed output"
                        className={`max-h-[480px] max-w-full object-contain transition-opacity duration-200 ${
                          transforming ? "opacity-0" : "opacity-100"
                        }`}
                      />
                    ) : (
                      <div className="max-w-xs text-center">
                        <p className="text-sm font-medium text-slate-700">
                          No preview generated yet
                        </p>
                        <p className="mt-1 text-xs text-slate-500">
                          Adjust orientation, crop, resize, or filters on the right, then click{" "}
                          <span className="font-medium text-slate-700">Apply Transform</span>.
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Right Control Inspector */}
        <aside className="flex w-full flex-col border-t lg:border-t-0 lg:border-l border-slate-200 bg-white lg:w-[390px] xl:w-[420px]">
          <div className="flex-1 overflow-y-auto p-5 space-y-5">
            {/* 1. Orientation */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900">Orientation</h2>
                {Number(rotate) !== 0 && (
                  <button
                    type="button"
                    onClick={() => handleRotationChange(0)}
                    className="text-xs font-medium text-blue-600 hover:text-blue-700 cursor-pointer"
                  >
                    Reset
                  </button>
                )}
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {ROTATE_PRESETS.map((deg) => (
                  <button
                    key={deg}
                    type="button"
                    onClick={() => handleRotationChange(deg)}
                    className={`rounded-md border px-2 py-1.5 text-xs font-medium tabular-nums transition cursor-pointer ${
                      Number(rotate) === deg
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    {deg}°
                  </button>
                ))}
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-500" htmlFor="rotate-input">
                  Custom angle (degrees)
                </label>
                <input
                  id="rotate-input"
                  type="number"
                  value={rotate}
                  onChange={(e) => handleRotationChange(e.target.value)}
                  className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm tabular-nums focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                />
              </div>
            </div>

            <hr className="border-slate-200" />

            {/* 2. Crop */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900">Crop</h2>
                <button
                  type="button"
                  onClick={toggleCrop}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                    cropEnabled
                      ? "bg-red-50 text-red-600 hover:bg-red-100"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  {cropEnabled ? "Clear Crop" : "Enable Crop"}
                </button>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {ASPECT_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => handleAspectPreset(preset.value)}
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                      aspectRatio === preset.value && cropEnabled
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              {cropEnabled && cropRect && (
                <div className="grid grid-cols-2 gap-2.5">
                  {[
                    { key: "x", label: "X Offset" },
                    { key: "y", label: "Y Offset" },
                    { key: "width", label: "Crop Width" },
                    { key: "height", label: "Crop Height" },
                  ].map((field) => (
                    <div key={field.key}>
                      <label className="mb-1 block text-xs text-slate-500">
                        {field.label}
                      </label>
                      <input
                        type="number"
                        min={field.key === "x" || field.key === "y" ? 0 : 1}
                        value={cropRect[field.key]}
                        onChange={(e) => handleCropInputChange(field.key, e.target.value)}
                        className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm tabular-nums focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>

            <hr className="border-slate-200" />

            {/* 3. Resize / Scale */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">Resize</h2>
                  {effectiveDimensions.width > 0 && (
                    <p className="text-xs text-slate-500 tabular-nums">
                      Base: {effectiveDimensions.width} × {effectiveDimensions.height} px
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setAspectRatioLock(!aspectRatioLock)}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition cursor-pointer ${
                    aspectRatioLock
                      ? "border-blue-200 bg-blue-50 text-blue-700"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  }`}
                  title="Lock aspect ratio"
                >
                  <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75">
                    {aspectRatioLock ? (
                      <path strokeLinecap="round" strokeLinejoin="round" d="M7 11V7a5 5 0 0110 0v4M5 11h14v10H5V11z" />
                    ) : (
                      <path strokeLinecap="round" strokeLinejoin="round" d="M7 11V7a5 5 0 019.9-1M5 11h14v10H5V11z" />
                    )}
                  </svg>
                  {aspectRatioLock ? "Locked" : "Unlocked"}
                </button>
              </div>

              <div className="grid grid-cols-3 gap-1.5">
                {SCALE_PRESETS.map((factor) => (
                  <button
                    key={factor}
                    type="button"
                    onClick={() => handleScaleSelect(factor)}
                    className={`rounded-md border px-2.5 py-1.5 text-xs font-medium tabular-nums transition cursor-pointer ${
                      scaleFactor === factor
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    {factor}x
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-xs text-slate-500" htmlFor="resize-width">
                    Width (px)
                  </label>
                  <input
                    id="resize-width"
                    type="number"
                    min={1}
                    max={MAX_DIMENSION}
                    placeholder={effectiveDimensions.width || "Auto"}
                    value={resize.width}
                    onChange={(e) => handleResizeInput("width", e.target.value)}
                    className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm tabular-nums focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-500" htmlFor="resize-height">
                    Height (px)
                  </label>
                  <input
                    id="resize-height"
                    type="number"
                    min={1}
                    max={MAX_DIMENSION}
                    placeholder={effectiveDimensions.height || "Auto"}
                    value={resize.height}
                    onChange={(e) => handleResizeInput("height", e.target.value)}
                    className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm tabular-nums focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                  />
                </div>
              </div>
            </div>

            <hr className="border-slate-200" />

            {/* 4. Format & Effects */}
            <div className="space-y-3">
              <h2 className="text-sm font-semibold text-slate-900">Format & Effects</h2>

              <div className="grid grid-cols-4 gap-1.5">
                {FORMAT_OPTIONS.map((opt) => (
                  <button
                    key={opt.label}
                    type="button"
                    onClick={() => setFormat(opt.value)}
                    className={`rounded-md border px-2 py-1.5 text-xs font-medium transition cursor-pointer ${
                      format === opt.value
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="space-y-2">
                <label className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-sm hover:bg-slate-50 cursor-pointer">
                  <span className="font-medium text-slate-700">Grayscale</span>
                  <input
                    type="checkbox"
                    checked={filters.grayscale}
                    onChange={(e) =>
                      setFilters((prev) => ({ ...prev, grayscale: e.target.checked }))
                    }
                    className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                </label>

                <label className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-sm hover:bg-slate-50 cursor-pointer">
                  <span className="font-medium text-slate-700">Sepia Tone</span>
                  <input
                    type="checkbox"
                    checked={filters.sepia}
                    onChange={(e) =>
                      setFilters((prev) => ({ ...prev, sepia: e.target.checked }))
                    }
                    className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                </label>

                <label className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-sm hover:bg-slate-50 cursor-pointer">
                  <div>
                    <span className="block font-medium text-slate-700">Remove Background (AI)</span>
                    <span className="block text-xs text-slate-500">
                      Uses rembg (outputs PNG if format is Original)
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={removeBg}
                    onChange={(e) => setRemoveBg(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                </label>
              </div>
            </div>
          </div>

          {/* Sticky Inspector Footer */}
          <div className="border-t border-slate-200 bg-slate-50 p-4 space-y-2.5">
            <button
              type="button"
              onClick={applyTransform}
              disabled={transforming || !image}
              className="w-full rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-blue-700 disabled:bg-slate-300 disabled:cursor-not-allowed transition cursor-pointer"
            >
              {transforming ? "Processing..." : "Apply Transform"}
            </button>

            <div className="flex gap-2">
              <input
                type="text"
                readOnly
                value={backendURL}
                placeholder="Transform URL will appear here"
                className="flex-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-600 focus:outline-none"
              />
              <button
                type="button"
                onClick={handleCopy}
                disabled={!backendURL}
                className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 disabled:cursor-not-allowed transition cursor-pointer"
              >
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
          </div>
        </aside>
      </div>

      <ConfirmDialog
        isOpen={showDeleteConfirm}
        title="Delete Image"
        message="Are you sure you want to delete this image and all transformed variants? This action cannot be undone."
        onConfirm={handleConfirmDelete}
        onCancel={() => setShowDeleteConfirm(false)}
        isDangerous
      />
      <ToastContainer toasts={toasts} />
    </div>
  );
};

export default TransformImage;
