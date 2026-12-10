import welcomeFox from "./assets/welcome-fox-3d.webp";
import "./ProjectWelcomeArt.css";

export function ProjectWelcomeArt() {
  return (
    <img
      aria-hidden="true"
      className="project-welcome-art"
      src={welcomeFox}
      width={1526}
      height={1031}
      alt=""
      draggable={false}
    />
  );
}
