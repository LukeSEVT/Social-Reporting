// Original geometric studies for the fictional Forma Studio sample content.
import { mkdirSync, writeFileSync } from "node:fs";
const pieces = [
  `<rect width="160" height="100" fill="#d2bd9e"/><path d="M0 72 65 21v79H0" fill="#ab714d"/><path d="M65 21 112 6v94H65" fill="#ecd7bb"/><path d="m83 38 14-7v30l-14 3zm0 38 14-4v28H83" fill="#50453a"/><path d="M112 6 160 25v75h-48" fill="#bc9982"/>`,
  `<rect width="160" height="100" fill="#929e83"/><path d="M0 70Q39 20 90 60t70-25v65H0" fill="#414f41"/><path d="M-5 100q70-65 99-26t75-16v42" fill="#c6bd90"/><circle cx="112" cy="27" r="13" fill="#e1d6b7"/>`,
  `<rect width="160" height="100" fill="#dcc5ad"/><path d="M0 100V32l60-18v86" fill="#e7d7c6"/><path d="M62 100V58c0-34 47-42 47-8v50" fill="#ae7957"/><path d="M77 100V62c0-17 16-21 16-4v42" fill="#5c4b40"/><path d="m119 100 41-28v28" fill="#c0a184"/>`,
  `<rect width="160" height="100" fill="#92a5ad"/><path d="m-20 100 87-91 46 63 24-19 42 47" fill="#636d77"/><path d="m8 100 61-90-12 49 14-5-21 46" fill="#c2c7c7"/><path d="m51 100 76-52 48 52" fill="#404e53"/>`,
  `<rect width="160" height="100" fill="#d9cec3"/><path d="M0 64h160v36H0" fill="#afa08c"/><ellipse cx="93" cy="85" rx="40" ry="5" fill="#8e7d67"/><path d="M81 22h19v12c0 12 20 16 17 38s-51 26-52 3 19-28 17-40z" fill="#82523f"/><path d="M40 43h19l4 38c1 10-32 10-31 0z" fill="#efe4d0"/>`,
  `<rect width="160" height="100" fill="#c7c8bb"/><path d="M0 10 101 0 42 100H0" fill="#868e78"/><path d="m40 100 61-100h13L61 100" fill="#e5ddc8"/><path d="m99 100 61-67v67" fill="#7a816f"/>`,
];
mkdirSync("public/thumbs", { recursive: true });
pieces.forEach((v, i) =>
  writeFileSync(
    `public/thumbs/${i + 1}.svg`,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 100">${v}</svg>\n`,
  ),
);
