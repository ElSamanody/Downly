import Button from "../Button";
import DownloadResults from "./DownloadResults";
import ProcessingStatus from "./ProcessingStatus";

function MediaJobCard({ job, onCancel, labels }) {
  const isTerminal =
    job.status === "completed" ||
    job.status === "failed" ||
    job.status === "cancelled";
  const outputType = job.mode === "video" ? labels.mp4 : labels.mp3;

  return (
    <article className="media-job-card" aria-label={`${labels.job}: ${job.title}`}>
      <header className="media-job-header">
        {job.thumbnail && <img className="media-job-thumbnail" src={job.thumbnail} alt="" />}
        <div className="media-job-details">
          <h3>{job.title}</h3>
          <p>
            {labels.output}: {outputType}
            {job.selectedFormat ? ` · ${job.selectedFormat}` : ""}
          </p>
        </div>
      </header>

      <ProcessingStatus
        status={job.status}
        stage={job.stage}
        progress={job.progress}
        labels={labels.statusLabels}
      />

      {job.error?.message && (
        <p className="media-job-error" role="alert">
          {job.error.message}
          {job.error.code ? ` (${job.error.code})` : ""}
        </p>
      )}
      {job.pollError?.message && !isTerminal && (
        <p className="media-job-warning" role="status">
          {labels.pollWarning}: {job.pollError.message}
        </p>
      )}
      {job.operationError?.message && !isTerminal && (
        <p className="media-job-error" role="alert">
          {job.operationError.message}
          {job.operationError.code ? ` (${job.operationError.code})` : ""}
        </p>
      )}

      {job.status !== "failed" && job.status !== "cancelled" && (
        <DownloadResults outputs={job.outputs} labels={labels.downloadLabels} />
      )}

      {!isTerminal && (
        <Button
          type="button"
          className="media-job-cancel"
          disabled={job.status === "cancelling"}
          onClick={() => onCancel(job.jobId)}
        >
          {job.status === "cancelling" ? labels.cancelling : labels.cancel}
        </Button>
      )}
    </article>
  );
}

function MediaJobs({ jobs, onCancel, labels }) {
  if (jobs.length === 0) {
    return null;
  }

  return (
    <section className="media-jobs" aria-label={labels.title}>
      <h2>{labels.title}</h2>
      <div className="media-job-list">
        {jobs.map((job) => (
          <MediaJobCard key={job.jobId} job={job} onCancel={onCancel} labels={labels} />
        ))}
      </div>
    </section>
  );
}

export default MediaJobs;
