import Button from "../components/Button";
import Input from "../components/Input";
import MediaJobs from "../components/downloader/MediaJobs";
import OutputSelector from "../components/downloader/OutputSelector";

function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return null;
  }

  const totalSeconds = Math.floor(seconds);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const remainingSeconds = totalSeconds % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(remainingSeconds).padStart(2, "0")}`
    : `${minutes}:${String(remainingSeconds).padStart(2, "0")}`;
}

function handleUrlChange(event, currentUrl, setUrl, resetAnalysis) {
  const nextUrl = event.target.value;
  if (nextUrl !== currentUrl) {
    resetAnalysis();
  }
  setUrl(nextUrl);
}

function Hero({
  t,
  url,
  setUrl,
  analysis,
  analysisStatus,
  analysisError,
  analyze,
  resetAnalysis,
  mode,
  setMode,
  selectedFormatKey,
  setSelectedFormatKey,
  jobs,
  submissionsByKey,
  startJob,
  cancelJob,
}) {
  const isAnalyzing = analysisStatus === "loading";
  const hasAnalysis = analysisStatus === "success" && analysis;
  const formatOptions =
    mode === "video" ? analysis?.videoOptions || [] : analysis?.audioOptions || [];
  const selectedOption = formatOptions.find(
    (option) => option.formatKey === selectedFormatKey
  );
  const submissionKey = analysis
    ? JSON.stringify([analysis.analysisId, mode, selectedFormatKey])
    : "";
  const submission = submissionKey
    ? submissionsByKey[submissionKey]
    : null;
  const canAnalyze =
    url.trim().length > 0 &&
    !isAnalyzing &&
    typeof analyze === "function";

  function handleClear() {
    setUrl("");
    resetAnalysis();
  }

  function handleAnalyze(event) {
    event.preventDefault();
    if (!canAnalyze) {
      return;
    }
    void analyze(url);
  }

  function handleDownload() {
    if (hasAnalysis && selectedOption && !submission?.isSubmitting) {
      void startJob(analysis.analysisId, mode, selectedFormatKey, {
        title: analysis.title,
        thumbnail: analysis.thumbnail,
        selectedFormat: selectedOption.label,
      });
    }
  }

  return (
    <section className="hero" id="home">
      <span className="hero-badge">
        <span className="badge-dot"></span>
        {t.heroBadge}
      </span>

      <h1>
        {t.heroTitle}
        <br />
        <span>{t.heroTitleHighlight}</span>
      </h1>

      <p className="hero-description">{t.subtitle}</p>

      <form className="download-form" onSubmit={handleAnalyze}>
        <Input
          value={url}
          onChange={(event) => handleUrlChange(event, url, setUrl, resetAnalysis)}
          placeholder={t.placeholder}
          ariaLabel={t.placeholder}
          onClear={handleClear}
        />

        <Button type="submit" className="analyze-button" disabled={!canAnalyze}>
          {isAnalyzing ? t.analyzing : t.analyze}
          <span>→</span>
        </Button>
      </form>

      {isAnalyzing && (
        <p className="analysis-message loading" role="status" aria-live="polite">
          {t.analysisLoading}
        </p>
      )}

      {analysisStatus === "failure" && (
        <p className="analysis-message invalid" role="alert">
          {analysisError?.code === "ANALYSIS_DISABLED"
            ? t.analysisUnavailable
            : analysisError?.message || t.analysisFailure}
          {analysisError?.code ? ` (${analysisError.code})` : ""}
        </p>
      )}

      {hasAnalysis && (
        <>
          <section className="analysis-summary" aria-live="polite">
            {analysis.thumbnail && (
              <img className="analysis-thumbnail" src={analysis.thumbnail} alt="" />
            )}
            <div className="analysis-details">
              <span className="analysis-platform">{analysis.platform}</span>
              <h2>{analysis.title}</h2>
              {formatDuration(analysis.duration) && (
                <p>
                  {t.duration}: {formatDuration(analysis.duration)}
                </p>
              )}
            </div>
          </section>

          <OutputSelector
            mode={mode}
            onModeChange={(nextMode) => {
              setMode(nextMode);
              setSelectedFormatKey("");
            }}
            options={formatOptions}
            selectedFormatKey={selectedFormatKey}
            onFormatChange={setSelectedFormatKey}
            labels={{
              label: t.outputLabel,
              modeLabel: t.modeLabel,
              video: t.video,
              audio: t.audio,
              formatLabel: t.formatLabel,
            }}
          />

          {formatOptions.length === 0 && (
            <p className="analysis-message invalid" role="status">
              {t.noFormats}
            </p>
          )}

          {selectedOption && (
            <>
              <Button
                type="button"
                className="analyze-button download-selected-button"
                disabled={Boolean(submission?.isSubmitting)}
                onClick={handleDownload}
              >
                {submission?.isSubmitting ? t.downloading : t.downloadSelected}
                <span>→</span>
              </Button>
              {submission?.error && (
                <p className="analysis-message invalid" role="alert">
                  {submission.error.message || t.jobStartError}
                  {submission.error.code ? ` (${submission.error.code})` : ""}
                </p>
              )}
            </>
          )}
        </>
      )}

      <MediaJobs
        jobs={jobs}
        onCancel={cancelJob}
        labels={{
          title: t.jobsTitle,
          job: t.jobLabel,
          output: t.output,
          mp4: t.mp4,
          mp3: t.mp3,
          cancel: t.cancelJob,
          cancelling: t.cancelling,
          pollWarning: t.pollWarning,
          statusLabels: {
            title: t.processingTitle,
            processing: t.processing,
            status: t.processingStatus,
            queued: t.queued,
            downloading: t.downloadingStatus,
            probing: t.probing,
            converting: t.converting,
            validating: t.validating,
            cancelling: t.cancelling,
            cancelled: t.cancelled,
            completed: t.completed,
            failed: t.failed,
          },
          downloadLabels: {
            title: t.downloadResults,
            original: t.downloadOriginal,
            mp3: t.downloadMp3,
            video: t.downloadVideo,
            audio: t.downloadAudio,
            selected: t.downloadSelected,
          },
        }}
      />

      <p className="legal-note">{t.note}</p>

      <div className="features">
        <div className="feature">
          <span className="feature-icon">✓</span>
          {t.secure}
        </div>

        <div className="feature">
          <span className="feature-icon">⚡</span>
          {t.fast}
        </div>

        <div className="feature">
          <span className="feature-icon">🔒</span>
          {t.private}
        </div>
      </div>
    </section>
  );
}

export default Hero;
