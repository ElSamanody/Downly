import FeatureTile from "../components/FeatureTile";
import SectionTitle from "../components/SectionTitle";

function Features({ t }) {
  return (
    <section className="features-section" id="about">
      <SectionTitle title={t.about} />

      <div className="features-grid">
        <FeatureTile
          variant="formats"
          label={t.tileFormatLabel}
          description={t.tileFormatDescription}
        >
          <span dir="ltr">MP4</span>
          <span className="feature-tile-mp3" dir="ltr">
            MP3
          </span>
        </FeatureTile>

        <FeatureTile variant="platforms" label={t.tilePlatformsLabel}>
          {t.platforms.map((platform) => (
            <span key={platform} dir={platform === "X" ? "ltr" : undefined}>
              {platform}
            </span>
          ))}
        </FeatureTile>

        <FeatureTile
          variant="account"
          label={t.tileNoAccountLabel}
          decoration={<span className="feature-tile-decoration" aria-hidden="true" />}
        >
          <p>{t.tileNoAccountText}</p>
        </FeatureTile>
      </div>
    </section>
  );
}

export default Features;
