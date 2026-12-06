export interface T01FixturesResult {
  pageName: string;
  frames: string[];
  warnings: string[];
}

interface ResolvedFixtureFonts {
  regularFont: FontName | null;
  boldFont: FontName | null;
}

const REGULAR_STYLE_RE = /^(regular|normal|book|medium|400)$/i;
const BOLD_STYLE_RE = /(bold|semibold|semi bold|demibold|heavy|black|medium|700|600)/i;
const PREFERRED_FALLBACK_FAMILIES = [
  'Noto Sans KR',
  'Pretendard',
  'Apple SD Gothic Neo',
  'Malgun Gothic',
  'NanumGothic',
  'IBM Plex Sans KR',
  'Roboto',
  'Noto Sans',
  'Open Sans',
  'Arial',
  'Helvetica',
  'Helvetica Neue',
  'Segoe UI',
] as const;
const MAX_REGULAR_FONT_CANDIDATES = 24;

function fontKey(font: FontName): string {
  return `${font.family}\0${font.style}`;
}

function formatErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isUnloadedFontError(message: string): boolean {
  return /unloaded font/i.test(message);
}

function prioritizeStyles(fonts: FontName[]): FontName[] {
  const regularLike: FontName[] = [];
  const nonItalic: FontName[] = [];
  const remaining: FontName[] = [];

  for (const font of fonts) {
    if (REGULAR_STYLE_RE.test(font.style)) {
      regularLike.push(font);
    } else if (!/italic|oblique/i.test(font.style)) {
      nonItalic.push(font);
    } else {
      remaining.push(font);
    }
  }

  return [...regularLike, ...nonItalic, ...remaining];
}

function buildRegularFontCandidates(
  probeDefaultFont: FontName | null,
  availableFonts: Font[],
): FontName[] {
  const seen = new Set<string>();
  const candidates: FontName[] = [];
  const addCandidate = (font: FontName | null | undefined): void => {
    if (!font) {
      return;
    }
    const key = fontKey(font);
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    candidates.push(font);
  };

  addCandidate({ family: 'Inter', style: 'Regular' });
  addCandidate(probeDefaultFont);

  const availableNames = availableFonts.map((font) => font.fontName);
  const interStyles = availableNames.filter((font) => font.family === 'Inter');
  for (const font of prioritizeStyles(interStyles)) {
    addCandidate(font);
  }

  for (const family of [
    'Noto Sans KR',
    'Pretendard',
    'Roboto',
    'Noto Sans',
    'Open Sans',
    'Arial',
  ]) {
    addCandidate({ family, style: 'Regular' });
  }

  const preferredSet = new Set<string>(PREFERRED_FALLBACK_FAMILIES);
  const preferredAvailable = availableNames.filter((font) => preferredSet.has(font.family));
  for (const font of prioritizeStyles(preferredAvailable)) {
    addCandidate(font);
  }

  for (const font of prioritizeStyles(availableNames)) {
    addCandidate(font);
  }

  return candidates.slice(0, MAX_REGULAR_FONT_CANDIDATES);
}

function buildBoldFontCandidates(regularFont: FontName, availableFonts: Font[]): FontName[] {
  const seen = new Set<string>([fontKey(regularFont)]);
  const candidates: FontName[] = [];
  const addCandidate = (font: FontName): void => {
    const key = fontKey(font);
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    candidates.push(font);
  };

  for (const style of ['Bold', 'Semi Bold', 'SemiBold', 'Medium']) {
    addCandidate({ family: regularFont.family, style });
  }

  const matchingAvailable = availableFonts
    .map((font) => font.fontName)
    .filter((font) => font.family === regularFont.family && BOLD_STYLE_RE.test(font.style));
  for (const font of matchingAvailable) {
    addCandidate(font);
  }

  return candidates;
}

async function resolveFixtureFonts(warnings: string[]): Promise<ResolvedFixtureFonts> {
  const probe = figma.createText();
  try {
    const probeDefaultFont = probe.fontName !== figma.mixed ? probe.fontName : null;

    let availableFonts: Font[] = [];
    try {
      availableFonts = await figma.listAvailableFontsAsync();
    } catch {
      availableFonts = [];
    }

    const regularCandidates = buildRegularFontCandidates(probeDefaultFont, availableFonts);
    let regularFont: FontName | null = null;
    let firstError: string | null = null;

    for (const candidate of regularCandidates) {
      try {
        await figma.loadFontAsync(candidate);
      } catch (err) {
        if (!firstError) {
          firstError = formatErrorMessage(err);
        }
        continue;
      }

      try {
        probe.fontName = candidate;
        probe.characters = 'T';
        regularFont = candidate;
        break;
      } catch (err) {
        const message = formatErrorMessage(err);
        if (!firstError) {
          firstError = message;
        }
        if (
          isUnloadedFontError(message) &&
          (!probeDefaultFont || fontKey(candidate) !== fontKey(probeDefaultFont))
        ) {
          break;
        }
      }
    }

    if (!regularFont) {
      const reason = firstError ? ` (${firstError})` : '';
      warnings.push(
        `폰트를 불러오지 못해 안내 텍스트 없이 검증 프레임만 생성했습니다${reason}. 로컬 Inter 폰트 중복 설치 여부나 Figma 폰트 캐시를 확인한 뒤 다시 시도해 주세요.`,
      );
      return { regularFont: null, boldFont: null };
    }

    let boldFont: FontName = regularFont;
    for (const boldCandidate of buildBoldFontCandidates(regularFont, availableFonts)) {
      try {
        await figma.loadFontAsync(boldCandidate);
        probe.fontName = boldCandidate;
        probe.characters = 'B';
        boldFont = boldCandidate;
        break;
      } catch {
        // Ignore unavailable bold weights and keep looking.
      }
    }

    if (regularFont.family !== 'Inter' || regularFont.style !== 'Regular') {
      warnings.push(
        `기본 폰트(Inter Regular)를 불러오지 못해 "${regularFont.family} ${regularFont.style}" 폰트로 대체했습니다.`,
      );
    } else if (boldFont.family === regularFont.family && boldFont.style === regularFont.style) {
      warnings.push('Inter Bold 폰트를 불러오지 못해 Regular 폰트로 대체했습니다.');
    }

    return { regularFont, boldFont };
  } finally {
    probe.remove();
  }
}

function solidPaint(r: number, g: number, b: number, opacity = 1): SolidPaint {
  return {
    type: 'SOLID',
    color: { r, g, b },
    opacity,
  };
}

function appendIfPresent(parent: FrameNode, child: SceneNode | null): void {
  if (child !== null) {
    parent.appendChild(child);
  }
}

function createText(
  name: string,
  characters: string,
  x: number,
  y: number,
  fontSize: number,
  color: { r: number; g: number; b: number },
  fontName: FontName | null,
): TextNode | null {
  if (!fontName) {
    return null;
  }

  const node = figma.createText();
  try {
    node.name = name;
    node.fontName = fontName;
    node.fontSize = fontSize;
    node.characters = characters;
    node.fills = [solidPaint(color.r, color.g, color.b)];
    node.x = x;
    node.y = y;
    return node;
  } catch {
    node.remove();
    return null;
  }
}

function createMarker(name: string, y: number, width: number, color: { r: number; g: number; b: number }): RectangleNode {
  const rect = figma.createRectangle();
  rect.name = name;
  rect.x = 0;
  rect.y = y;
  rect.resizeWithoutConstraints(width, 1);
  rect.fills = [solidPaint(color.r, color.g, color.b)];
  return rect;
}

function createGifSlot(
  name: string,
  y: number,
  width: number,
  height: number,
  label: string,
  fontName: FontName | null,
): { slot: RectangleNode; hint: TextNode | null } {
  const slot = figma.createRectangle();
  slot.name = name;
  slot.x = 0;
  slot.y = y;
  slot.resizeWithoutConstraints(width, height);
  slot.fills = [solidPaint(0.89, 0.92, 0.96)];
  slot.strokes = [solidPaint(0.24, 0.45, 0.85)];
  slot.strokeWeight = 2;
  slot.strokeAlign = 'INSIDE';

  const hint = createText(
    `${name}_안내`,
    label,
    24,
    y + Math.max(16, Math.floor(height / 2) - 18),
    18,
    { r: 0.16, g: 0.25, b: 0.42 },
    fontName,
  );
  return { slot, hint };
}

export async function createT01Fixtures(): Promise<T01FixturesResult> {
  const pageName = 'T01 검증';
  const warnings: string[] = [];

  let page = figma.root.children.find((p) => p.name === pageName);
  if (!page) {
    page = figma.createPage();
    page.name = pageName;
    await figma.setCurrentPageAsync(page);
  } else {
    await figma.setCurrentPageAsync(page);
    for (const child of [...page.children]) {
      child.remove();
    }
  }

  const { regularFont, boldFont } = await resolveFixtureFonts(warnings);

  const collections = await figma.variables.getLocalVariableCollectionsAsync();
  let collection = collections.find((c) => c.name === 'T01 Theme');
  if (!collection) {
    collection = figma.variables.createVariableCollection('T01 Theme');
  }

  const defaultModeId = collection.defaultModeId;
  let accentModeId: string | null = collection.modes[1]?.modeId ?? null;
  if (!accentModeId) {
    try {
      accentModeId = collection.addMode('Accent');
    } catch {
      warnings.push(
        '현재 파일/플랜에서 추가 Variable Mode 생성이 제한되어 기본 모드만 적용했습니다.',
      );
    }
  }

  let bgVariable: Variable | null = null;
  for (const varId of collection.variableIds) {
    const existing = await figma.variables.getVariableByIdAsync(varId);
    if (existing && existing.name === 'surface/bg' && existing.resolvedType === 'COLOR') {
      bgVariable = existing;
      break;
    }
  }
  if (!bgVariable) {
    bgVariable = figma.variables.createVariable('surface/bg', collection, 'COLOR');
  }
  bgVariable.setValueForMode(defaultModeId, { r: 0.96, g: 0.97, b: 0.99 });
  if (accentModeId) {
    bgVariable.setValueForMode(accentModeId, { r: 0.9, g: 0.94, b: 1 });
  }

  const createdFrameNames: string[] = [];

  // 1. 기준 프레임: 860 x 12,000 px, GIF 슬롯 Y=4,000 (860 x 480)
  const baseline = figma.createFrame();
  baseline.name = '01_기준_상세페이지_860x12000';
  baseline.x = 0;
  baseline.y = 0;
  baseline.resizeWithoutConstraints(860, 12000);
  baseline.clipsContent = true;
  baseline.fills = [solidPaint(1, 1, 1)];
  page.appendChild(baseline);

  const heroBg = figma.createRectangle();
  heroBg.name = '상단_히어로_배경';
  heroBg.x = 0;
  heroBg.y = 0;
  heroBg.resizeWithoutConstraints(860, 640);
  heroBg.fills = [solidPaint(0.08, 0.11, 0.18)];
  baseline.appendChild(heroBg);

  appendIfPresent(
    baseline,
    createText(
      '상단_타이틀',
      'T01 기준 상세페이지 (860 × 12,000 px)',
      48,
      96,
      36,
      { r: 1, g: 1, b: 1 },
      boldFont,
    ),
  );

  const shadowCard = figma.createFrame();
  shadowCard.name = '상단_그림자_카드';
  shadowCard.x = 48;
  shadowCard.y = 760;
  shadowCard.resizeWithoutConstraints(764, 420);
  shadowCard.cornerRadius = 16;
  shadowCard.fills = [solidPaint(0.97, 0.98, 1)];
  shadowCard.effects = [
    {
      type: 'DROP_SHADOW',
      color: { r: 0, g: 0.05, b: 0.15, a: 0.14 },
      offset: { x: 0, y: 12 },
      radius: 24,
      spread: 0,
      visible: true,
      blendMode: 'NORMAL',
    },
  ];
  appendIfPresent(
    shadowCard,
    createText(
      '카드_제목',
      '정적 상단 구간 [0, 4000) · 그림자 및 중첩 프레임 검증',
      32,
      40,
      24,
      { r: 0.1, g: 0.13, b: 0.2 },
      boldFont,
    ),
  );
  baseline.appendChild(shadowCard);

  const nestedAuto = figma.createFrame();
  nestedAuto.name = '중첩_오토레이아웃_구간';
  nestedAuto.layoutMode = 'VERTICAL';
  nestedAuto.primaryAxisSizingMode = 'FIXED';
  nestedAuto.counterAxisSizingMode = 'FIXED';
  nestedAuto.x = 48;
  nestedAuto.y = 1320;
  nestedAuto.resizeWithoutConstraints(764, 600);
  nestedAuto.paddingTop = 32;
  nestedAuto.paddingBottom = 32;
  nestedAuto.paddingLeft = 32;
  nestedAuto.paddingRight = 32;
  nestedAuto.itemSpacing = 20;
  nestedAuto.fills = [solidPaint(0.95, 0.96, 0.98)];
  for (let i = 1; i <= 3; i += 1) {
    const row = figma.createFrame();
    row.name = `오토레이아웃_항목_${i}`;
    row.resizeWithoutConstraints(700, 120);
    row.fills = [solidPaint(1, 1, 1)];
    appendIfPresent(
      row,
      createText(
        `항목_텍스트_${i}`,
        `특장점 블록 #${i} — 오토 레이아웃 내부 텍스트`,
        24,
        44,
        20,
        { r: 0.15, g: 0.18, b: 0.24 },
        regularFont,
      ),
    );
    nestedAuto.appendChild(row);
  }
  baseline.appendChild(nestedAuto);

  baseline.appendChild(createMarker('경계_상단_1px_Y3999', 3999, 860, { r: 1, g: 0, b: 1 }));
  const gif1 = createGifSlot(
    'GIF_슬롯_01 (860x480)',
    4000,
    860,
    480,
    '여기에 01-basic-opaque-860x480.gif 채우기를 삽입하세요 (Y=4000..4480)',
    regularFont,
  );
  baseline.appendChild(gif1.slot);
  appendIfPresent(baseline, gif1.hint);
  baseline.appendChild(createMarker('경계_하단_1px_Y4480', 4480, 860, { r: 0, g: 0.9, b: 1 }));

  const bottomBanner = figma.createFrame();
  bottomBanner.name = '하단_상세_섹션';
  bottomBanner.x = 48;
  bottomBanner.y = 4680;
  bottomBanner.resizeWithoutConstraints(764, 1800);
  bottomBanner.fills = [solidPaint(0.96, 0.97, 0.99)];
  appendIfPresent(
    bottomBanner,
    createText(
      '하단_안내_텍스트',
      '정적 하단 구간 [4480, 12000) · 높이 7,520 px',
      32,
      48,
      26,
      { r: 0.1, g: 0.13, b: 0.2 },
      boldFont,
    ),
  );
  baseline.appendChild(bottomBanner);
  baseline.appendChild(createMarker('경계_최하단_1px_Y11999', 11999, 860, { r: 1, g: 0, b: 1 }));
  createdFrameNames.push(baseline.name);

  // 2. 소수점 캔버스 좌표 루트 프레임
  const fractional = figma.createFrame();
  fractional.name = '02_소수점좌표_프레임';
  fractional.x = 1100.3;
  fractional.y = 200.7;
  fractional.resizeWithoutConstraints(860, 2400);
  fractional.clipsContent = true;
  fractional.fills = [solidPaint(1, 1, 1)];
  page.appendChild(fractional);
  appendIfPresent(
    fractional,
    createText(
      '소수점_설명',
      '루트 캔버스 좌표가 소수점(1100.3, 200.7)일 때 1px 오차 검증용',
      32,
      48,
      22,
      { r: 0.12, g: 0.14, b: 0.2 },
      boldFont,
    ),
  );
  fractional.appendChild(createMarker('경계_상단_1px_Y799', 799, 860, { r: 1, g: 0, b: 1 }));
  const gif2 = createGifSlot(
    'GIF_슬롯_02_소수점좌표 (860x480)',
    800,
    860,
    480,
    'GIF 슬롯 (Y=800..1280)',
    regularFont,
  );
  fractional.appendChild(gif2.slot);
  appendIfPresent(fractional, gif2.hint);
  fractional.appendChild(createMarker('경계_하단_1px_Y1280', 1280, 860, { r: 0, g: 0.9, b: 1 }));
  createdFrameNames.push(fractional.name);

  // 3. 상위 Section의 Variable Mode 상속 프레임
  const section = figma.createSection();
  section.name = '03_Section_VariableMode';
  section.x = 2200;
  section.y = 0;
  section.resizeWithoutConstraints(1060, 2600);
  page.appendChild(section);
  try {
    section.setExplicitVariableModeForCollection(collection, accentModeId ?? defaultModeId);
  } catch {
    warnings.push('Section에 explicitVariableMode를 설정하는 중 경고가 발생했습니다.');
  }

  const varFrame = figma.createFrame();
  varFrame.name = '03_변수모드_프레임';
  varFrame.x = 100;
  varFrame.y = 100;
  varFrame.resizeWithoutConstraints(860, 2400);
  varFrame.clipsContent = true;
  varFrame.fills = [
    figma.variables.setBoundVariableForPaint(solidPaint(1, 1, 1), 'color', bgVariable),
  ];
  section.appendChild(varFrame);
  appendIfPresent(
    varFrame,
    createText(
      '변수모드_설명',
      '상위 Section의 Variable Mode 색상이 복제 렌더링 후에도 유지되는지 검증',
      32,
      48,
      22,
      { r: 0.12, g: 0.14, b: 0.2 },
      boldFont,
    ),
  );
  const gif3 = createGifSlot(
    'GIF_슬롯_03_변수모드 (860x480)',
    800,
    860,
    480,
    'GIF 슬롯 (Y=800..1280)',
    regularFont,
  );
  varFrame.appendChild(gif3.slot);
  appendIfPresent(varFrame, gif3.hint);
  createdFrameNames.push(`${section.name} / ${varFrame.name}`);

  // 4. 형제 마스크(isMask) 프레임
  const maskFrame = figma.createFrame();
  maskFrame.name = '04_형제마스크_isMask';
  maskFrame.x = 3500;
  maskFrame.y = 0;
  maskFrame.resizeWithoutConstraints(860, 2400);
  maskFrame.clipsContent = true;
  maskFrame.fills = [solidPaint(1, 1, 1)];
  page.appendChild(maskFrame);
  appendIfPresent(
    maskFrame,
    createText(
      '마스크_설명',
      '같은 부모의 앞선 형제 isMask=true 노드에 의해 클리핑되는 미지원 케이스',
      32,
      48,
      20,
      { r: 0.12, g: 0.14, b: 0.2 },
      boldFont,
    ),
  );

  const maskContainer = figma.createFrame();
  maskContainer.name = '마스크_그룹';
  maskContainer.x = 0;
  maskContainer.y = 800;
  maskContainer.resizeWithoutConstraints(860, 480);
  maskContainer.clipsContent = false;
  maskContainer.fills = [];
  const maskEllipse = figma.createEllipse();
  maskEllipse.name = '앞선_형제_마스크';
  maskEllipse.x = 0;
  maskEllipse.y = 0;
  maskEllipse.resizeWithoutConstraints(860, 480);
  maskEllipse.fills = [solidPaint(0, 0, 0)];
  maskEllipse.isMask = true;
  maskContainer.appendChild(maskEllipse);

  const gif4 = createGifSlot(
    'GIF_슬롯_04_마스크대상 (860x480)',
    0,
    860,
    480,
    '앞선 형제 마스크가 적용된 GIF 슬롯',
    regularFont,
  );
  maskContainer.appendChild(gif4.slot);
  appendIfPresent(maskContainer, gif4.hint);
  maskFrame.appendChild(maskContainer);
  createdFrameNames.push(maskFrame.name);

  // 5. 다중 채우기([SOLID, IMAGE]) 프레임
  const multiFillFrame = figma.createFrame();
  multiFillFrame.name = '05_다중채우기_SOLID_IMAGE';
  multiFillFrame.x = 4600;
  multiFillFrame.y = 0;
  multiFillFrame.resizeWithoutConstraints(860, 2400);
  multiFillFrame.clipsContent = true;
  multiFillFrame.fills = [solidPaint(1, 1, 1)];
  page.appendChild(multiFillFrame);
  appendIfPresent(
    multiFillFrame,
    createText(
      '다중채우기_설명',
      '흰색 SOLID 채우기 위에 GIF IMAGE 채우기를 올려 [SOLID, IMAGE] 허용 검증',
      32,
      48,
      20,
      { r: 0.12, g: 0.14, b: 0.2 },
      boldFont,
    ),
  );
  const gif5 = createGifSlot(
    'GIF_슬롯_05_다중채우기 (860x480)',
    800,
    860,
    480,
    '이 레이어의 Fill 목록 상단에 GIF를 추가해 [SOLID, IMAGE] 구성',
    regularFont,
  );
  gif5.slot.fills = [solidPaint(1, 1, 1), solidPaint(0.89, 0.92, 0.96, 0.7)];
  multiFillFrame.appendChild(gif5.slot);
  appendIfPresent(multiFillFrame, gif5.hint);
  createdFrameNames.push(multiFillFrame.name);

  // 6. itemReverseZIndex 오토 레이아웃 프레임
  const reverseZFrame = figma.createFrame();
  reverseZFrame.name = '06_AutoLayout_ReverseZIndex';
  reverseZFrame.x = 5700;
  reverseZFrame.y = 0;
  reverseZFrame.layoutMode = 'VERTICAL';
  reverseZFrame.primaryAxisSizingMode = 'FIXED';
  reverseZFrame.counterAxisSizingMode = 'FIXED';
  reverseZFrame.resizeWithoutConstraints(860, 2400);
  reverseZFrame.itemSpacing = 0;
  reverseZFrame.itemReverseZIndex = true;
  reverseZFrame.clipsContent = true;
  reverseZFrame.fills = [solidPaint(1, 1, 1)];
  page.appendChild(reverseZFrame);

  const topAutoChild = figma.createFrame();
  topAutoChild.name = '상단_자식_블록';
  topAutoChild.resizeWithoutConstraints(860, 800);
  topAutoChild.fills = [solidPaint(0.97, 0.98, 1)];
  appendIfPresent(
    topAutoChild,
    createText(
      '역순Z_설명',
      'itemReverseZIndex = true 환경에서 그리기 순서·그림자 겹침 검증',
      32,
      48,
      22,
      { r: 0.12, g: 0.14, b: 0.2 },
      boldFont,
    ),
  );
  reverseZFrame.appendChild(topAutoChild);

  const gif6Slot = figma.createRectangle();
  gif6Slot.name = 'GIF_슬롯_06_ReverseZIndex (860x480)';
  gif6Slot.resizeWithoutConstraints(860, 480);
  gif6Slot.fills = [solidPaint(0.89, 0.92, 0.96)];
  reverseZFrame.appendChild(gif6Slot);

  const bottomAutoChild = figma.createFrame();
  bottomAutoChild.name = '하단_자식_블록';
  bottomAutoChild.resizeWithoutConstraints(860, 1120);
  bottomAutoChild.fills = [solidPaint(0.95, 0.96, 0.98)];
  reverseZFrame.appendChild(bottomAutoChild);
  createdFrameNames.push(reverseZFrame.name);

  page.selection = [baseline];
  figma.viewport.scrollAndZoomIntoView([baseline]);

  return {
    pageName,
    frames: createdFrameNames,
    warnings,
  };
}
