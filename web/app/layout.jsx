import "./style.css";
export const metadata = { title: "TechnoAI | Рабочее место технолога", description: "Локальный прототип технологического планирования" };
const themeInit = "try{if(localStorage.getItem('technoai-theme')==='dark')document.documentElement.dataset.theme='dark'}catch{}";
export default function Layout({children}) {
  return <html lang="ru" suppressHydrationWarning><head><script dangerouslySetInnerHTML={{__html:themeInit}}/></head><body>{children}</body></html>;
}