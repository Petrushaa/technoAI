import "@fontsource/ibm-plex-sans/cyrillic-400.css";
import "@fontsource/ibm-plex-sans/cyrillic-500.css";
import "@fontsource/ibm-plex-sans/cyrillic-600.css";
import "@fontsource/ibm-plex-sans/latin-400.css";
import "@fontsource/ibm-plex-sans/latin-500.css";
import "@fontsource/ibm-plex-sans/latin-600.css";
import "@fontsource/ibm-plex-mono/cyrillic-400.css";
import "@fontsource/ibm-plex-mono/cyrillic-500.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
import "./style.css";

export const metadata = {title: "TechnoAI · рабочее место технолога", description: "Локальный помощник инженера-технолога",
  icons: {icon: {url: "/technoai-mark.svg", type: "image/svg+xml", sizes: "any"}}};
const themeInit = "try{var p=localStorage.getItem('technoai-theme')||'system';var d=p==='dark'||(p==='system'&&matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.dataset.theme=d?'dark':'light'}catch(e){}";

export default function Layout({children}) {
  return <html lang="ru" suppressHydrationWarning>
    <head><script dangerouslySetInnerHTML={{__html: themeInit}}/></head>
    <body>{children}</body>
  </html>;
}
