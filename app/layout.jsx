import "./styles.css";

export const metadata = {
  title: "Signalnote — Social reporting",
  description: "Private social reporting for your brand.",
};
export default function Layout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
