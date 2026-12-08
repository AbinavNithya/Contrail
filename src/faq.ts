import "@fontsource-variable/jetbrains-mono"
import "./styles.css"
import "./faq.css"

/** Opening the FAQ at a section (faq.html#dials) unfolds the questions in it. */
function reveal() {
  const section = location.hash ? document.querySelector(location.hash) : null
  section?.querySelectorAll("details").forEach((details) => (details.open = true))
}
addEventListener("hashchange", reveal)
reveal()
