function Navbar({ t, setLanguage, theme, setTheme, isArabic }) {
  const handleLanguageChange = () => {
    setLanguage(isArabic ? "en" : "ar");
  };

  const handleThemeChange = () => {
    setTheme(theme === "dark" ? "light" : "dark");
  };

  return (
    <header className="navbar">
      <a href="#home" className="brand">
        <span className="brand-icon">D</span>
        <span>
          Downly<span className="brand-dot">.</span>
        </span>
      </a>

      <nav className="nav-links">
        <a href="#home">{t.home}</a>
        <a href="#about">{t.about}</a>
        <a href="#faq">{t.faq}</a>
      </nav>

      <div className="nav-actions">
        <button
          type="button"
          className="icon-button"
          onClick={handleLanguageChange}
          aria-label="Change language"
        >
          {isArabic ? "EN" : "عربي"}
        </button>

        <button
          type="button"
          className="icon-button theme-button"
          onClick={handleThemeChange}
          aria-label="Change theme"
        >
          {theme === "dark" ? "☀" : "☾"}
        </button>
      </div>
    </header>
  );
}

export default Navbar;
