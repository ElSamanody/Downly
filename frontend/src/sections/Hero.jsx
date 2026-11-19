import Button from "../components/Button";
import Input from "../components/Input";

function Hero({
  t,
  url,
  setUrl,
  status,
  platform,
  onAnalyze,
  setStatus,
  setPlatform,
}) {
  const isLoading = status === "loading";

  function handleClear() {
    setUrl("");
    setStatus("");
    setPlatform("");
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

      <form className="download-form" onSubmit={onAnalyze}>
        <Input
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          placeholder={t.placeholder}
          ariaLabel={t.placeholder}
          disabled={isLoading}
          onClear={handleClear}
        />

        <Button type="submit" className="analyze-button" disabled={isLoading}>
          {isLoading ? t.analyzing : t.analyze}
          <span>→</span>
        </Button>
      </form>

      {status === "valid" && (
        <p className="status-message valid">
          {t.valid}
          {platform}
        </p>
      )}

      {status === "invalid" && (
        <p className="status-message invalid">{t.invalid}</p>
      )}

      {status === "unknown" && (
        <p className="status-message invalid">{t.unknown}</p>
      )}

      {status === "serverError" && (
        <p className="status-message invalid">{t.serverError}</p>
      )}

      {status === "error" && (
        <p className="status-message invalid">{t.error}</p>
      )}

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
