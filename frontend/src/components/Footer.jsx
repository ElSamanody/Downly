function Footer({ t }) {
  return (
    <footer className="footer">
      <div className="footer-content">
        <a href="#home" className="brand">
          <bdi dir="ltr">
            Downly<span className="brand-dot">.</span>
          </bdi>
        </a>

        <p>{t.footer}</p>

        <a href="#home" className="back-to-top">
          ↑
        </a>
      </div>

      <div className="footer-bottom">
        <p>© {new Date().getFullYear()} Downly. All rights reserved.</p>
      </div>
    </footer>
  );
}

export default Footer;
