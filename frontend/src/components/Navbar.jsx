import Button from "./Button";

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
        <bdi dir="ltr">
          Downly<span className="brand-dot">.</span>
        </bdi>
      </a>

      <nav className="nav-links">
        <a href="#home">{t.home}</a>
        <a href="#about">{t.about}</a>
        <a href="#how-it-works">{t.navHowItWorks}</a>
        <a href="#faq">{t.faq}</a>
      </nav>

      <div className="nav-actions">
        <Button
          type="button"
          className="icon-button"
          variant="surface"
          onClick={handleLanguageChange}
          aria-label="Change language"
        >
          {isArabic ? "EN" : "عربي"}
        </Button>

        <Button
          type="button"
          className="icon-button theme-button"
          variant="surface"
          onClick={handleThemeChange}
          aria-label="Change theme"
        >
          {theme === "dark" ? "☀" : "☾"}
        </Button>
      </div>
    </header>
  );
}

export default Navbar;
