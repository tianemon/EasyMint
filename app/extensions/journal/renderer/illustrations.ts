import type { Layer } from "@shared/paper/model";
import { uid } from "../../../renderer/src/components/paper/common";

// Native 1000 × 1000 illustration coordinates. Keep pieces editable after
// ungrouping, with the same geometry on the canvas, on the shelf and in PNGs.
export function shape(path: string, color: string, alpha = 1): Layer {
  return { id: uid(), kind: "path", x: 0, y: 0, w: 1000, h: 1000, color, weight: 0, path, alpha };
}
export function line(path: string, ink: string, weight = 3, alpha = 1): Layer {
  return { id: uid(), kind: "path", x: 0, y: 0, w: 1000, h: 1000, ink, weight, path, alpha };
}
export function oval(x: number, y: number, w: number, h: number, color: string, angle = 0): Layer {
  return { id: uid(), kind: "ellipse", x, y, w, h, color, angle, weight: 0 };
}
function grain(ink: string, alpha = 0.14): Layer {
  return { id: uid(), kind: "dots", x: 0, y: 0, w: 1000, h: 1000, ink, alpha, amount: 0.72, seed: 37 };
}
const repeat = (n: number, fn: (i: number) => string) => Array.from({ length: n }, (_, i) => fn(i)).join(" ");

// Travel print. Snow, overhead wires and fields are separate ink passes.
export function railway(aspect: number): Layer[] {
  const dark = "#203D4A",
    light = "#FFEDD1";
  return [
    shape("M0 0H1000V1000H0Z", "#82C3D0"),
    oval(680, 83, 156, 156 * aspect, "#FFF3CE"),
    shape(
      "M0 177Q52 135 112 156Q152 55 211 138Q271 99 316 183L475 199L183 211H0Z M593 319Q631 299 674 303Q706 242 749 285Q798 232 833 286L1000 261V348H660Z",
      light,
      0.91,
    ),
    shape("M0 478L97 386L172 407L297 278L362 275L553 458L632 410L696 438L883 361L1000 392V729H0Z", "#678CA1"),
    shape("M122 445L297 278L362 275L508 417L372 348L398 388L340 326L314 362L302 333L261 385L265 356Z", "#FCF2D8"),
    shape("M0 492L168 394L281 457L362 421L571 534L808 430L1000 401V721H0Z", "#407583"),
    shape("M0 524Q90 453 242 480L463 547H688L723 493L1000 408V711H0Z", "#285A5F"),
    shape("M0 561H1000V768H0Z", "#68B9B3"),
    line("M0 578H368M471 592H661M786 580H1000M320 619H520M12 645H170M587 638H782", light, 4, 0.7),
    shape("M0 649L158 595L292 715L1000 670V1000H0Z", "#D9AD55"),
    shape("M0 705L1000 688V791L0 808Z", dark),
    // One scarlet two-car train. The window rhythm is broken by wider doors.
    ...[81, 483].flatMap((x) => [
      shape(`M${x} 700v-117q0-30 21-30h346q28 0 30 42l3 105Z`, "#C7442D"),
      shape(`M${x + 3} 565l13-24h356l13 24Z`, dark),
      shape(`M${x} 582h397v71H${x}Z M${x} 670h398v7H${x}Z`, light),
      shape(
        repeat(9, (i) => `M${x + 11 + i * 43} 591h34v49h-34Z`),
        dark,
      ),
      shape(
        repeat(9, (i) => `M${x + 14 + i * 43} 594h25l-19 20h-6Z`),
        "#85B4B4",
      ),
      line(`M${x + 48} 697V577h45v120M${x + 307} 697V577h45v120`, dark, 3),
      shape(`M${x + 26} 700h64v18h-64Z M${x + 300} 700h61v18h-61Z`, dark),
    ]),
    line("M0 734H1000M0 764H1000", "#B49971", 6),
    line(
      "M0 310Q207 400 494 403T1000 366M0 387L178 420L883 418L1000 406M0 436L178 462H883L1000 443M176 419L227 461M885 418L836 461M337 540L289 504L329 463L374 506L344 540",
      dark,
      4,
    ),
    shape(
      "M145 756L148 169H157L161 756Z M118 213H207V223H118Z M130 382H244V394H130Z M870 757L874 342H881L884 757Z M812 402H901V410H812Z",
      dark,
    ),
    line("M0 125L151 217Q639 372 1000 292M0 66L134 215M193 220Q647 347 1000 246", dark, 3),
    shape("M0 821L179 726L308 818L647 769L853 809L1000 739V1000H0Z", "#EBC35F"),
    shape("M0 913L155 800L177 894L293 879L358 1000H0Z M670 1000Q813 790 1000 829V1000Z", "#697943"),
    line(
      repeat(29, (i) => `M${(37 * i) % 1000} ${863 + ((i * 47) % 143)}l25-84m-10 33l16-8`),
      "#9D702E",
      4,
      0.58,
    ),
    shape(
      repeat(28, (i) => `M${((37 * i) % 1000) + 21} ${779 + ((i * 47) % 143)}q11-30 15-1l-7 26q-14 2-8-25Z`),
      "#FFF0A9",
    ),
    grain("#183E4A"),
  ];
}

// A street at blue hour. The pavement repeats the light of the windows.
export function bookshop(aspect: number): Layer[] {
  const ink = "#142138",
    light = "#FFCB74",
    pale = "#FFEBB4";
  return [
    shape("M0 0H1000V1000H0Z", "#315575"),
    oval(117, 95, 82, 82 * aspect, "#EADBAE"),
    shape("M0 554V238H90V310H135V422H248V265H315V367H396V518L772 210H882V192H942V103H1000V710H0Z", "#203753"),
    shape(
      "M29 309H66V338H29Z M54 451H79V510H54Z M172 468H208V510H172Z M270 292H304V329H270Z M890 261H923V311H890Z M955 144H969V193H955Z M932 568H991V598H932Z",
      light,
      0.8,
    ),
    shape("M0 705L1000 705V1000H0Z", "#203452"),
    shape("M287 718L792 728L918 1000H94Z", "#37637D"),
    shape("M358 691H572L519 1000H221Z M677 689H731L794 1000H723Z", light, 0.51),
    line(
      repeat(31, (i) => `M${(i * 373) % 840} ${736 + ((i * 61) % 254)}h${36 + ((i * 41) % 163)}`),
      ink,
      7,
      0.83,
    ),
    line("M245 823H376M491 790H523M356 941H436M602 809H696M678 890H774M142 967H244M418 852H517", pale, 5, 0.91),
    shape("M256 255H806V722H256Z", ink),
    shape("M278 334H788V697H278Z", "#945040"),
    shape("M292 375H606V657H292Z M636 373H749V681H636Z", light),
    shape("M311 413H489L389 640H311Z M639 424H718L643 601Z", pale, 0.81),
    line("M305 607H594M305 537H594M660 494H749", "#783D2B", 9),
    ...["#A74934", "#325169", "#B8773E", "#EEEACB"].map((c, i) =>
      shape(
        repeat(
          8,
          (j) =>
            `M${316 + i * 14 + (j % 4) * 68} ${j < 4 ? 602 : 532}v-${19 + ((j * 17 + i * 7) % 39)}h10V${j < 4 ? 602 : 532}Z`,
        ),
        c,
      ),
    ),
    line("M384 378V659M521 378V659M630 644H756M691 384V640", ink, 10),
    line("M345 385V459M495 389V438M699 380V442", ink, 3),
    shape("M323 474L338 445H352L368 474Z M470 456L486 425H501L517 456Z M678 458L691 433H708L722 458Z", ink),
    shape("M231 205H845V249H231Z M256 258H807V326H256Z", "#24364B"),
    shape("M247 309H805L838 395H201Z", "#A83E35"),
    shape(
      repeat(7, (i) => `M${255 + i * 83} 311h41l${-40 + i * 11} 82h-47Z`),
      "#F3AB66",
    ),
    shape("M200 392H839V409H200Z M248 700H813V717H248Z", "#132234"),
    line("M422 259L501 284L580 259M422 259V289L501 312L580 289V259M501 284V312", light, 6),
    line("M217 694V348M173 355H244M85 0Q382 194 679 115T1000 64M952 0Q797 204 0 290", ink, 6),
    oval(175, 324, 63, 99, pale),
    shape("M160 312H251L227 285H184Z M170 311H240V329H170Z M166 417H241V430H166Z", ink),
    // Cat silhouette, with a curling tail and two small reflections.
    line("M518 697Q466 725 455 687Q448 663 435 696", ink, 12),
    shape("M486 707Q470 642 496 590L489 546L512 562L534 558L551 534L555 588Q582 665 555 707Z", ink),
    oval(507, 583, 7, 10, light),
    oval(534, 582, 7, 10, light),
    shape(
      "M0 0H83Q125 74 60 104Q105 146 0 212Z M1000 0V441Q884 420 900 331Q822 299 854 235Q779 271 754 179Q674 217 636 142Q560 91 635 0Z",
      "#132738",
    ),
    line("M843 721L866 185M866 308L736 142M860 430L1000 264", ink, 18),
    line(
      repeat(14, (i) => `M${(i * 373) % 1000} ${73 + ((i * 67) % 844)}l-7 36`),
      "#C5E2E5",
      3,
      0.6,
    ),
    { kind: "rain", id: uid(), x: 0, y: 0, w: 1000, h: 1000, amount: 0.32, alpha: 0.25, ink: "#C8DCED", seed: 81 },
    grain("#F3D8AC", 0.1),
  ];
}

// A pressed poppy. Each bloom and stem can be moved independently.
function poppy(x: number, y: number, size: number, angle: number, aspect: number, orange: boolean): Layer {
  const [red, lit, deep] = orange
    ? (["#EB8531", "#FFC459", "#C2542A"] as const)
    : (["#D84F3B", "#F88460", "#A5392F"] as const);
  const children = [
    shape("M502 534C325 478 160 200 285 154Q319 43 435 111Q552 6 647 98Q793 51 805 226Q810 385 502 534Z", red),
    shape(
      "M500 554Q257 582 110 444Q18 391 89 266Q63 163 224 180Q441 215 500 554Z M552 494Q656 129 809 219Q917 189 912 342Q1018 416 897 492Q969 629 760 659Z",
      lit,
    ),
    shape("M551 483Q679 449 897 360Q914 481 812 511Q786 716 544 584Z", red),
    shape("M528 544Q369 363 108 381Q21 587 154 646Q136 767 310 765Q464 836 528 544Z", red),
    shape("M507 500Q688 500 803 692Q858 864 695 872Q586 984 469 872Q345 929 251 807Q250 653 507 500Z", lit),
    shape(
      "M525 557Q498 702 435 791Q545 612 452 583L331 619L403 532L327 382L484 454L548 296L590 426L699 390L640 502L704 575Z",
      deep,
    ),
    line(
      "M469 407Q354 267 355 191M476 445L210 291M399 563L215 599M516 600L557 820M620 607L718 743M650 510L797 439M601 371L699 220",
      "#FFF2B6",
      8,
      0.55,
    ),
    oval(424, 406, 186, 190, "#453A29"),
    ...Array.from({ length: 11 }, (_, i) => {
      const a = (i * Math.PI * 2) / 11;
      return oval(503 + 114 * Math.cos(a), 484 + 104 * Math.sin(a), 26, 29, "#624225");
    }),
    oval(458, 431, 111, 118, "#AAA04C"),
    oval(475, 448, 64, 71, "#D6BB5A"),
  ];
  return {
    kind: "group",
    id: uid(),
    x: x - size / 2,
    y: y - (size * aspect) / 2,
    w: size,
    h: size * aspect,
    angle,
    children,
  };
}
export function specimen(aspect: number): Layer[] {
  return [
    line(
      "M311 964C610 530 665 583 638 184M388 852Q208 623 292 382M529 665Q906 591 867 408M420 825Q716 785 838 629",
      "#446944",
      7,
    ),
    line("M349 950Q499 721 792 700M563 636Q399 527 380 284M384 854Q320 561 100 608", "#9BA453", 4),
    shape(
      "M541 671Q779 698 812 565Q715 544 541 671Z M566 603Q405 485 431 363Q569 444 566 603Z M359 769Q234 543 103 562Q118 717 359 769Z M402 843Q583 744 705 805Q529 924 402 843Z",
      "#50784D",
    ),
    shape(
      "M350 788Q340 597 409 531Q446 714 350 788Z M607 540Q823 389 791 313Q631 371 607 540Z M302 887Q289 785 170 792Q191 871 302 887Z M711 724Q817 638 945 663Q907 731 711 724Z",
      "#82954A",
    ),
    line(
      "M125 579L350 761M790 577L568 664M435 396L559 571M441 837L668 813M392 579L354 777M628 513L779 340",
      "#E4CE8A",
      3,
    ),
    shape("M857 415Q782 350 873 329Q926 362 857 415Z M393 304Q326 259 363 219Q427 207 393 304Z", "#698145"),
    oval(853, 311, 44, 60, "#E3A645", 16),
    poppy(637, 195, 407, -14, aspect, false),
    poppy(282, 389, 322, 25, aspect, true),
    {
      kind: "tape",
      id: uid(),
      x: 185,
      y: 821,
      w: 381,
      h: 71,
      color: "#D3BB8A",
      accent: "#B89860",
      angle: 12,
      alpha: 0.8,
    },
  ];
}

function softBall(x: number, y: number, rx: number, ry: number, angle: number, colors: string[]): Layer {
  const children = colors.map((color, i) => {
    const k = i / (colors.length - 1);
    return oval(204 * k, 83 * k, (1 - 0.69 * k) * 1000, (1 - 0.73 * k) * 1000, color);
  });
  return { kind: "group", id: uid(), x: x - rx, y: y - ry, w: rx * 2, h: ry * 2, angle, children };
}

// Soft, rounded forms modeled in the same family as the pocket garden sample.
export function garden(): Layer[] {
  const green = ["#427F61", "#5F9C6D", "#78B880", "#94CB8D", "#A4D790", "#AFDE99"];
  const white = ["#D0C4AD", "#E4DFD2", "#F2EEE4", "#FAF7EE", "#FFFDF8", "#FFFFFF"];
  return [
    oval(181, 873, 627, 89, "#B7C7AA"),
    oval(249, 874, 478, 65, "#8BA985"),
    line("M530 749Q548 546 463 350", "#487950", 53),
    line("M511 711Q530 528 460 350", "#80B77A", 28),
    softBall(373, 597, 152, 74, 31, green),
    softBall(673, 530, 140, 76, -35, green),
    shape("M287 687H738Q716 928 679 921H355Q307 920 287 687Z", "#B96043"),
    shape("M292 676H697Q671 893 641 901H361Q322 913 292 676Z", "#E38B5B"),
    shape("M304 683H568L557 903H366Q329 909 304 683Z", "#F2A675"),
    line("M342 760Q351 854 373 866", "#FFD0A1", 20),
    { kind: "rect", id: uid(), x: 249, y: 658, w: 523, h: 90, color: "#B25C46", weight: 0 },
    { kind: "rect", id: uid(), x: 239, y: 648, w: 509, h: 83, color: "#F3A473", weight: 0 },
    line("M274 663H643", "#FFCA94", 17),
    ...Array.from({ length: 8 }, (_, i) => {
      const a = ((i * 45 + 18) * Math.PI) / 180;
      return softBall(460 + 178 * Math.cos(a), 297 + 178 * Math.sin(a), 115, 88, i * 45 + 18, white);
    }),
    softBall(456, 298, 155, 155, 0, ["#E68F38", "#F2A33D", "#FFBC4A", "#FFCF5B", "#FFDB71", "#FFDF7A"]),
    oval(383, 258, 25, 38, "#573822"),
    oval(494, 253, 25, 38, "#573822"),
    oval(355, 300, 44, 24, "#F39453"),
    oval(509, 295, 44, 24, "#F39453"),
    line("M417 309Q461 372 496 306", "#704126", 13),
    softBall(833, 217, 55, 55, 0, ["#E18855", "#F7A769", "#FFC18B", "#FFD1AC"]),
    softBall(143, 472, 44, 44, 0, green),
  ];
}

export function breakfast(): Layer[] {
  return [
    shape("M0 0H1000V1000H0Z", "#F7E3B8"),
    shape(
      repeat(7, (i) => `M${i * 150} 0h63v1000h-63Z`),
      "#D46749",
      0.34,
    ),
    shape(
      repeat(7, (i) => `M0 ${i * 150}h1000v63H0Z`),
      "#CD5935",
      0.32,
    ),
    shape("M0 0H315L0 286Z M396 0H688L0 657V378Z", "#FFF4D3", 0.55),
    oval(54, 318, 712, 707, "#B36842"),
    oval(23, 268, 710, 708, "#30618C"),
    oval(46, 291, 664, 662, "#FFFAE5"),
    oval(90, 339, 573, 570, "#E6D4B1"),
    oval(120, 357, 542, 532, "#FFF5D8"),
    shape("M184 577Q89 497 192 445Q266 388 334 424Q446 346 491 473L584 729L272 836Z", "#9F4A27"),
    shape("M188 563Q114 519 190 457L351 411Q440 376 455 464L548 693L269 788Z", "#E7A13B"),
    shape("M202 541Q138 508 218 469Q312 422 348 448Q437 396 434 482L508 681L290 740Z", "#FFD780"),
    shape("M266 587C180 463 392 393 430 517Q538 641 424 680Q269 758 266 587Z", "#FFFCEE"),
    oval(299, 491, 155, 147, "#EB8C25"),
    oval(298, 480, 141, 130, "#FFB72E"),
    oval(319, 497, 54, 23, "#FFDF6E", -18),
    shape("M790 819Q728 693 815 632Q849 762 790 819Z M787 815Q801 686 943 703Q910 817 787 815Z", "#427556"),
    oval(644, 748, 132, 108, "#BE392A", -35),
    oval(775, 790, 118, 143, "#E44926", 14),
    line("M664 789l24-20M804 863l4-24", "#FFB679", 13),
    oval(524, 57, 480, 483, "#975036"),
    oval(525, 21, 468, 472, "#F7EDCE"),
    oval(574, 75, 366, 364, "#D4B988"),
    line("M833 320Q961 453 962 329Q976 279 885 239", "#FFFAE1", 48),
    oval(570, 49, 330, 329, "#FFFAE1"),
    oval(594, 72, 282, 282, "#703D2A"),
    oval(600, 80, 260, 257, "#C08249"),
    oval(607, 89, 249, 212, "#945731"),
    shape("M733 257Q586 175 678 137Q703 126 730 163Q760 114 800 152Q848 199 733 257Z", "#F3D8A5"),
    grain("#9C5734", 0.18),
  ];
}
