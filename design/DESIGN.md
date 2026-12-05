# SolarTwin design system — "quiet, precise, premium" (Apple keynote / Linear / Vercel)
Principles: one idea per screen · data is the only colour · generous negative space · nothing decorative that moves.
- Canvas: #07080B. Surfaces: rgba(255,255,255,.035) + 1px border rgba(255,255,255,.07), backdrop-filter: blur(24px) saturate(140%), radius 16px, no drop-shadow glow.
- Text: Inter (../vendor/inter-latin.woff2 or relative). Display 600, letter-spacing -0.035em, line-height 1.02. Body 400 15px/1.55 #9BA1AD. Labels 500 11px uppercase letter-spacing .14em #6B7280. Numbers: font-variant-numeric: tabular-nums, weight 600, white.
- Accent: ONE warm sun accent #F5B84A (buttons, active step, key number). Data ramp (plasma #0d0887→#7e03a8→#cc4778→#f89540→#f0f921) ONLY for data. SDG colours only in the tiny SDG chip group.
- No emoji, no gradient text except none, no glowing borders, max 1 primary button per screen; secondary buttons are text + hairline.
- Spacing 8-pt grid; panel padding 24/28; max 2 floating panels at once; edge margins 32px desktop / 16px mobile.
- Motion: 240–420ms, cubic-bezier(.2,.8,.2,1); fade+8px rise for panels; number count-ups ≤600ms; respect prefers-reduced-motion.
- Performance: devicePixelRatio cap 1.75 (1.25 on mobile); pause render loops when tab hidden / view not visible; no layout thrash in animation frames; lazy-load heavy libs/data; target 60 fps on a laptop iGPU.
