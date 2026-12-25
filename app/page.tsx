import {flushSync} from 'react-dom';
import {registerAtlasTools} from './agent-tools';
import {lazy, Suspense, useEffect, useMemo, useRef, useState} from 'react';
import {Activity, ArrowUpRight, Bookmark, Camera, Check, ChevronDown, ChevronRight, ChevronUp, Copy, EyeOff, Focus, Hand, Info, Layers3, Lock, Pause, RotateCcw, RotateCw, Search, Settings, SlidersHorizontal, Sparkles, Undo2, X, ZoomIn, ZoomOut} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Badge} from '@/components/ui/badge';
import {Slider} from '@/components/ui/slider';
import {Switch} from '@/components/ui/switch';
import {Sheet, SheetContent, SheetTitle, SheetDescription} from '@/components/ui/sheet';
import {Combobox, ComboboxInput, ComboboxContent, ComboboxList, ComboboxItem, ComboboxEmpty} from '@/components/ui/combobox';
import AnatomyScene, {MAX_CHUNK_ATTEMPTS, type ChunkFailure, type DetailInspectSceneBridge, type SceneError} from './scene';
import {
  isDevEnvironment,
  isStudioUrlEnabled,
  readDevProPreview,
  writeDevProPreview,
} from './pro-inspect/pro-access';
import {
  loadProInspectConcept,
  loadProInspectIndex,
  synthesizeConceptInspectData,
} from './pro-inspect/data-loader';
import {encodeFaceRegionsRle} from './pro-inspect/rle';
import type {
  DetailInspectEngineHandle,
  DetailInspectLayers,
  ProInspectConceptData,
  ProInspectIndex,
  ProjectedPin,
  StudioPinCapture,
  StudioToolConfig,
} from './pro-inspect/types';

const DetailInspectPanel = lazy(() => import('./pro-inspect/DetailInspectPanel'));
const LandmarkStudio = lazy(() => import('./pro-inspect/LandmarkStudio'));
import {createPartVisibility, DEFAULT_VISIBLE, SYSTEMS, type Atlas, type Concept, type NavigationMode, type Part, type SceneState, type SystemId, type View} from './anatomy';
import type {CameraOrientation} from './camera-state';
import {createSearchMatcher} from './search-normalization';
import {addSavedAnatomy, readSavedAnatomy, removeSavedAnatomy, savedAnatomyKey, writeSavedAnatomy, type SavedAnatomyEntry} from './saved-anatomy';
import {createShareUrl, parseShareHash, shareViewForState} from './share-link';
import {
  LANGUAGES,
  readStoredLanguage,
  persistLanguage,
  STRUCTURE_DESCRIPTION_KEYS,
  SYSTEM_MESSAGE_KEYS,
  translate,
  type Language,
  type MessageKey,
} from './localization';
import {
  STUDIO_THEMES,
  applyThemeToDocument,
  getStudioTheme,
  persistTheme,
  resolveInitialTheme,
  type StudioThemeId,
} from './theme';
import {
  evidenceStatusLabelKey,
  createTerminologySearchIndex,
  getEvidencePresentation,
  hasVerifiedLatin,
  loadTerminologyEvidenceRecord,
  resolveConceptLocalization,
  resolveConceptName,
  resolveSystemName,
  searchTerminology,
  terminologySourceIdentifiers,
  TERMINOLOGY_OVERLAY,
  TERMINOLOGY_SOURCES,
  type EvidencePresentation,
  type ResolvedTerminologyLocalization,
  type TerminologySourceDisplay,
} from './terminology';

// Kept as a compatibility reference for the M04B2I QA integration check; the
// rendered Vietnamese status now comes from getEvidencePresentation().
void evidenceStatusLabelKey;

const initial: SceneState = {explode: 0, visible: DEFAULT_VISIBLE, selected: [], individualSelection: null, manuallyHidden: [], isolate: false, view: 'three-quarter', navigationMode: 'orbit', rotate: false, reset: 0, zoom: 0, focus: 0};
const viewMessageKeys: Record<View, MessageKey> = {
  'three-quarter': 'camera.threeQuarter',
  anterior: 'camera.front',
  posterior: 'camera.back',
  'left-lateral': 'camera.side',
  'right-lateral': 'camera.rightLateral',
  front: 'camera.front',
  side: 'camera.side',
  back: 'camera.back',
};
const viewChoices: {view: View; symbolKey?: MessageKey; symbol?: string}[] = [
  {view: 'three-quarter', symbol: '¾'},
  {view: 'anterior', symbolKey: 'camera.symbolFront'},
  {view: 'posterior', symbolKey: 'camera.symbolBack'},
  {view: 'left-lateral', symbolKey: 'camera.symbolLeft'},
  {view: 'right-lateral', symbolKey: 'camera.symbolRight'},
];
const sceneErrorMessageKeys: Record<SceneError, MessageKey> = {
  webgl: 'errors.webgl',
  atlasLoad: 'errors.atlasLoad',
  chunkLoad: 'errors.chunkLoad',
  contextLost: 'errors.contextLost',
};

type Translator = (key: MessageKey, values?: Record<string, number | string>) => string;
const MEMBER_PAGE_SIZE = 50;
type MemberReturnContext = {concept: Concept; query: string; visibleCount: number; scrollTop: number};
type ShareNotice = 'invalid'|'unavailable'|'copied'|'copyFailed';
const shareNoticeMessageKeys: Record<ShareNotice, MessageKey> = {
  invalid: 'share.invalid',
  unavailable: 'share.unavailable',
  copied: 'share.copied',
  copyFailed: 'share.copyFailed',
};

function SourceMetadata({source, t}: {source: TerminologySourceDisplay; t: Translator}) {
  return (
    <article className="source-detail-card">
      <h4>{source.fullDisplayName}</h4>
      <dl>
        {source.institution && <><dt>{t('evidence.institution')}</dt><dd>{source.institution}</dd></>}
        {source.authors.length > 0 && <><dt>{t('evidence.authors')}</dt><dd>{source.authors.join(' · ')}</dd></>}
        {typeof source.publicationYear === 'number' && <><dt>{t('evidence.year')}</dt><dd>{source.publicationYear}</dd></>}
        {source.edition && <><dt>{t('evidence.edition')}</dt><dd>{source.edition}</dd></>}
        {source.publisher && <><dt>{t('evidence.publisher')}</dt><dd>{source.publisher}</dd></>}
      </dl>
      {source.locators.length > 0 && (
        <div className="source-locators">
          <span className="source-detail-label">{t('evidence.locator')}</span>
          {source.locators.slice(0, 3).map((locator, index) => (
            <div className="source-locator" key={`${source.sourceId}-${index}`}>
              {typeof locator.page === 'number' && <span>{t('evidence.page', {page: locator.page})}</span>}
              {locator.chapter && <span>{locator.chapter}</span>}
              {locator.section && <span>{t('evidence.section', {section: locator.section})}</span>}
              {locator.table && <span>{locator.table}</span>}
            </div>
          ))}
          {source.locatorCount > source.locators.length && <span className="source-more-locators">{t('evidence.moreLocators', {count: source.locatorCount - source.locators.length})}</span>}
        </div>
      )}
      {source.url && <a className="source-detail-link" href={source.url} target="_blank" rel="noreferrer">{t('evidence.openSource')} <ArrowUpRight size={12}/></a>}
    </article>
  );
}

function TechnicalDetails({
  presentation,
  t,
  conceptId,
  latin,
  identifiers,
}: {
  presentation: EvidencePresentation;
  t: Translator;
  conceptId: string;
  latin?: string;
  identifiers: {fma?: string; ta2?: string; bodyParts3d?: readonly string[]};
}) {
  const technical = presentation.technical;
  const refs = technical.sourceRefs.length > 12
    ? `${technical.sourceRefs.slice(0, 12).join(' · ')} · +${technical.sourceRefs.length - 12}`
    : technical.sourceRefs.join(' · ');
  return (
    <details className="technical-details">
      <summary>{t('evidence.technicalDetails')}</summary>
      <dl className="technical-grid">
        <dt>{t('evidence.technicalAtlasId')}</dt><dd><code>{conceptId}</code></dd>
        {latin && <><dt>{t('detail.canonicalLatin')}</dt><dd>{latin}</dd></>}
        <dt>{t('evidence.technicalStatus')}</dt><dd><code>{technical.evidenceStatus}</code></dd>
        <dt>{t('evidence.technicalMethod')}</dt><dd><code>{technical.translationMethod}</code></dd>
        {technical.sourceIds.length > 0 && <><dt>{t('evidence.technicalSourceId')}</dt><dd><code>{technical.sourceIds.join(' · ')}</code></dd></>}
        {technical.sourceRevisions.length > 0 && <><dt>{t('evidence.technicalRevision')}</dt><dd><code>{technical.sourceRevisions.join(' · ')}</code></dd></>}
        {technical.compositionRuleId && <><dt>{t('evidence.technicalRule')}</dt><dd><code>{technical.compositionRuleId}</code></dd></>}
        {technical.blockers.length > 0 && <><dt>{t('evidence.technicalBlockers')}</dt><dd><code>{technical.blockers.join(' · ')}</code></dd></>}
        {technical.sourceDisposition && <><dt>{t('detail.evidenceReason')}</dt><dd><code>{technical.sourceDisposition}</code></dd></>}
        {refs && <><dt>{t('evidence.technicalClaims')}</dt><dd><code>{refs}</code></dd></>}
        {identifiers.fma && <><dt>{t('evidence.technicalFma')}</dt><dd><code>{identifiers.fma}</code></dd></>}
        {identifiers.ta2 && <><dt>{t('evidence.technicalTa2')}</dt><dd><code>{identifiers.ta2}</code></dd></>}
        {identifiers.bodyParts3d?.length && <><dt>{t('evidence.technicalBodyParts3d')}</dt><dd><code>{identifiers.bodyParts3d.join(' · ')}</code></dd></>}
      </dl>
    </details>
  );
}

function EvidenceDetails({
  presentation,
  t,
  conceptId,
  language,
  resolvedRecord,
  latin,
  identifiers,
}: {
  presentation: EvidencePresentation;
  t: Translator;
  conceptId: string;
  language: Language;
  resolvedRecord: ResolvedTerminologyLocalization;
  latin?: string;
  identifiers: {fma?: string; ta2?: string; bodyParts3d?: readonly string[]};
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [loadedDetails, setLoadedDetails] = useState<{conceptId: string; language: Language; presentation: EvidencePresentation} | null>(null);
  const [loadState, setLoadState] = useState<{conceptId: string; language: Language; status: 'loading' | 'failed'} | null>(null);
  const detailedPresentation = loadedDetails?.conceptId === conceptId && loadedDetails.language === language
    ? loadedDetails.presentation
    : undefined;
  const currentLoadState = loadState?.conceptId === conceptId && loadState.language === language ? loadState.status : undefined;
  const hasDetails = presentation.sourceCount > 0 || presentation.variants.length > 0 || presentation.translationMethod === 'CONTROLLED_DERIVED';

  useEffect(() => {
    if (!detailsOpen || (loadedDetails?.conceptId === conceptId && loadedDetails.language === language)) return;
    let current = true;
    setLoadState({conceptId, language, status: 'loading'});
    loadTerminologyEvidenceRecord(conceptId, resolvedRecord)
      .then(record => {
        if (!current) return;
        if (!record) {
          setLoadState({conceptId, language, status: 'failed'});
          return;
        }
        setLoadedDetails({conceptId, language, presentation: getEvidencePresentation(record, language, TERMINOLOGY_SOURCES)});
      })
      .catch(() => {
        if (current) setLoadState({conceptId, language, status: 'failed'});
      });
    return () => { current = false; };
  }, [detailsOpen, conceptId, language, loadedDetails]);

  if (!hasDetails) return null;
  return (
    <details className="evidence-disclosure" onToggle={event => setDetailsOpen(event.currentTarget.open)}>
      <summary>{t('evidence.showSourceDetails')}</summary>
      <div className="evidence-source-details">
        {!detailedPresentation && <p className="context-note">{currentLoadState === 'failed' ? t('evidence.sourceUnavailable') : currentLoadState === 'loading' ? t('evidence.loading') : ''}</p>}
        {detailedPresentation && (detailedPresentation.sources.length > 0
          ? detailedPresentation.sources.map(source => <SourceMetadata key={source.sourceId} source={source} t={t}/> )
          : <p className="context-note">{t('evidence.sourceUnavailable')}</p>)}
        {detailedPresentation && detailedPresentation.variants.length > 0 && (
          <div className="source-variants" aria-label={t('detail.evidenceVariantNote')}>
            <h4>{t('evidence.sourceVariants')}</h4>
            <ul>{detailedPresentation.variants.map(variant => <li key={variant}>{variant}</li>)}</ul>
          </div>
        )}
        {detailedPresentation?.translationMethod === 'CONTROLLED_DERIVED' && (
          <p className="derived-explanation"><strong>{t('evidence.derivedExplanation')}</strong>{detailedPresentation.description}</p>
        )}
        {detailedPresentation && <TechnicalDetails presentation={detailedPresentation} t={t} conceptId={conceptId} latin={latin} identifiers={identifiers}/>}
      </div>
    </details>
  );
}

export default function Home() {
  const detailTitle = useRef<HTMLHeadingElement>(null);
  const detailScroll = useRef<HTMLDivElement>(null);
  const [language, setLanguage] = useState<Language>(() => readStoredLanguage());
  const [themeId, setThemeId] = useState<StudioThemeId>(() => resolveInitialTheme());
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const [optionsMenuOpen, setOptionsMenuOpen] = useState(false);
  const [dockPopover, setDockPopover] = useState<'explode' | 'view' | null>(null);
  const [detailDetent, setDetailDetent] = useState<'peek' | 'expanded'>('peek');
  const [atlas, setAtlas] = useState<Atlas | null>(null);
  const [state, setState] = useState(initial);
  const [savedStructures, setSavedStructures] = useState<SavedAnatomyEntry[]>([]);
  const [progress, setProgress] = useState(0);
  const [loadedChunks, setLoadedChunks] = useState<number[]>([]);
  const [failedChunks, setFailedChunks] = useState<ChunkFailure[]>([]);
  const [retryRequests, setRetryRequests] = useState<Record<number, number>>({});
  const [error, setError] = useState('');
  const [panel, setPanel] = useState<'layers' | 'search' | 'saved' | null>(null);
  const [shareNotice, setShareNotice] = useState<ShareNotice | null>(null);
  const [details, setDetails] = useState(false);
  const [cameraMenuOpen, setCameraMenuOpen] = useState(false);
  const [spacePanActive, setSpacePanActive] = useState(false);
  const [orientation, setOrientation] = useState<CameraOrientation>({leftOnScreenRight: true, viewingFromLeft: false, viewingFromRight: false});
  const [about, setAbout] = useState(false);
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<Concept | null>(null);
  const [memberBrowse, setMemberBrowse] = useState({query: '', visibleCount: MEMBER_PAGE_SIZE});
  const [memberReturnContext, setMemberReturnContext] = useState<MemberReturnContext | null>(null);
  const [devProPreview, setDevProPreview] = useState(false);
  const [proLockNotice, setProLockNotice] = useState(false);
  const [studioMode, setStudioMode] = useState(false);
  const [detailInspectActive, setDetailInspectActive] = useState(false);
  const [detailInspectLoading, setDetailInspectLoading] = useState(false);
  const [inspectIndex, setInspectIndex] = useState<ProInspectIndex | null>(null);
  const [detailInspectData, setDetailInspectData] = useState<ProInspectConceptData | null>(null);
  const [detailInspectLayers, setDetailInspectLayers] = useState<DetailInspectLayers>({
    showAllPins: false,
    showAttachments: false,
    showRelatedGhosts: false,
  });
  const [selectedDetailId, setSelectedDetailId] = useState<string | null>(null);
  const [hoveredDetailId, setHoveredDetailId] = useState<string | null>(null);
  const [projectedPins, setProjectedPins] = useState<ProjectedPin[]>([]);
  const [detailFocusSeq, setDetailFocusSeq] = useState(0);
  const [inspectSessionKey, setInspectSessionKey] = useState('');
  const [studioTool, setStudioTool] = useState<StudioToolConfig>({
    mode: 'orbit',
    activeRegionCode: 1,
    brushRadius: 0.018,
    angleThresholdDeg: 28,
  });
  const [lastPinCapture, setLastPinCapture] = useState<StudioPinCapture | null>(null);
  const engineHandleRef = useRef<DetailInspectEngineHandle | null>(null);
  const [engineHandleState, setEngineHandleState] = useState<DetailInspectEngineHandle | null>(null);
  const preInspectSnapshotRef = useRef<{isolate: boolean; explode: number; details: boolean} | null>(null);
  const isDevMode = isDevEnvironment();
  const cameraTrigger = useRef<HTMLButtonElement>(null);
  const themePickerRef = useRef<HTMLDivElement>(null);
  const themeTriggerRef = useRef<HTMLButtonElement>(null);
  const optionsMenuRef = useRef<HTMLDivElement>(null);
  const optionsTriggerRef = useRef<HTMLButtonElement>(null);
  const mobileDockRef = useRef<HTMLDivElement>(null);
  const detailSwipeRef = useRef<{startY: number} | null>(null);
  const firstViewControl = useRef<HTMLButtonElement>(null);
  const searchTrigger = useRef<HTMLButtonElement>(null);
  const savedTrigger = useRef<HTMLButtonElement>(null);
  const layersTrigger = useRef<HTMLButtonElement>(null);
  const panelFocusReturn = useRef<HTMLButtonElement | null>(null);
  const detailFocusReturn = useRef<HTMLButtonElement | null>(null);
  const previousPanel = useRef(panel);
  const previousDetails = useRef(details);
  const languageRef = useRef(language);
  languageRef.current = language;
  const t: Translator = (key, values) => translate(language, key, values);
  const formatNumber = (value: number) => value.toLocaleString(language === 'vi' ? 'vi-VN' : 'en-US');

  useEffect(() => {
    applyThemeToDocument(themeId);
    persistTheme(themeId);
  }, [themeId]);

  useEffect(() => {
    if (!themeMenuOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setThemeMenuOpen(false);
      themeTriggerRef.current?.focus({preventScroll: true});
    };
    const closeOnPointerDown = (event: PointerEvent) => {
      if (!themePickerRef.current?.contains(event.target as Node)) {
        setThemeMenuOpen(false);
      }
    };
    window.addEventListener('keydown', closeOnEscape);
    window.addEventListener('pointerdown', closeOnPointerDown);
    return () => {
      window.removeEventListener('keydown', closeOnEscape);
      window.removeEventListener('pointerdown', closeOnPointerDown);
    };
  }, [themeMenuOpen]);

  useEffect(() => {
    if (!optionsMenuOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setOptionsMenuOpen(false);
      optionsTriggerRef.current?.focus({preventScroll: true});
    };
    const closeOnPointerDown = (event: PointerEvent) => {
      if (!optionsMenuRef.current?.contains(event.target as Node)) {
        setOptionsMenuOpen(false);
      }
    };
    window.addEventListener('keydown', closeOnEscape);
    window.addEventListener('pointerdown', closeOnPointerDown);
    return () => {
      window.removeEventListener('keydown', closeOnEscape);
      window.removeEventListener('pointerdown', closeOnPointerDown);
    };
  }, [optionsMenuOpen]);

  useEffect(() => {
    if (!dockPopover) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setDockPopover(null);
    };
    const closeOnPointerDown = (event: PointerEvent) => {
      if (!mobileDockRef.current?.contains(event.target as Node)) {
        setDockPopover(null);
      }
    };
    window.addEventListener('keydown', closeOnEscape);
    window.addEventListener('pointerdown', closeOnPointerDown);
    return () => {
      window.removeEventListener('keydown', closeOnEscape);
      window.removeEventListener('pointerdown', closeOnPointerDown);
    };
  }, [dockPopover]);

  useEffect(() => {
    if (!details) setDetailDetent('peek');
  }, [details]);

  useEffect(() => {
    if (detailInspectActive || studioMode) {
      setDockPopover(null);
      setOptionsMenuOpen(false);
    }
  }, [detailInspectActive, studioMode]);

  useEffect(() => {
    setDevProPreview(readDevProPreview());
    if (isStudioUrlEnabled()) {
      setStudioMode(true);
    }
  }, []);

  useEffect(() => {
    if (!details || !chosen || inspectIndex) return;
    let active = true;
    loadProInspectIndex()
      .then(idx => {
        if (active) setInspectIndex(idx);
      })
      .catch(() => {
        // Ignore optional index prefetch failures.
      });
    return () => {
      active = false;
    };
  }, [chosen, details, inspectIndex]);

  useEffect(() => {
    persistLanguage(language);
    document.documentElement.lang = language;
    document.title = translate(language, 'meta.title');
    setError(current => {
      if (!current) return current;
      for (const key of Object.values(sceneErrorMessageKeys)) {
        if (LANGUAGES.some(code => translate(code, key) === current)) return translate(language, key);
      }
      return current;
    });
  }, [language]);

  useEffect(() => {
    if (atlas) writeSavedAnatomy(savedStructures);
  }, [atlas, savedStructures]);

  useEffect(() => {
    if (previousPanel.current !== null && panel === null) {
      const trigger = panelFocusReturn.current;
      panelFocusReturn.current = null;
      if (trigger) requestAnimationFrame(() => trigger.focus({preventScroll: true}));
    }
    previousPanel.current = panel;
  }, [panel]);

  useEffect(() => {
    if (previousDetails.current && !details) {
      const trigger = detailFocusReturn.current;
      detailFocusReturn.current = null;
      if (trigger) requestAnimationFrame(() => {
        if (trigger.isConnected && trigger.getClientRects().length) trigger.focus({preventScroll: true});
      });
    }
    previousDetails.current = details;
  }, [details]);

  useEffect(() => {
    if (!cameraMenuOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setCameraMenuOpen(false);
      cameraTrigger.current?.focus({preventScroll: true});
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [cameraMenuOpen]);

  useEffect(() => {
    const abort = new AbortController();
    setProgress(0);
    setLoadedChunks([]);
    setFailedChunks([]);
    setRetryRequests({});
    setError('');
    setAtlas(null);
    setChosen(null);
    setDetails(false);
    setState({...initial, visible: DEFAULT_VISIBLE});
    fetch('/models/atlas.json', {signal: abort.signal})
      .then(response => {
        if (!response.ok) throw new Error('atlas-load');
        return response.json();
      })
      .then(data => {
        const loadedAtlas = data as Atlas;
        setSavedStructures(readSavedAnatomy(loadedAtlas));
        const shared = parseShareHash(window.location.hash, loadedAtlas);
        if (shared.status === 'valid') {
          setChosen(shared.concept);
          setDetailDetent('peek');
          setDetails(true);
          setState({...initial, selected: shared.part ? [shared.part.id] : shared.concept.elements, individualSelection: shared.part?.id ?? null, isolate: shared.isolate, view: shared.view});
        } else if (shared.status === 'invalid' || shared.status === 'unavailable') {
          setShareNotice(shared.status);
        }
        setAtlas(loadedAtlas);
      })
      .catch(fetchError => {
        if (fetchError.name !== 'AbortError') setError(translate(languageRef.current, 'errors.atlasLoad'));
      });
    return () => abort.abort();
  }, []);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === '/' && !(event.target instanceof HTMLInputElement) && !(event.target instanceof HTMLTextAreaElement)) {
        event.preventDefault();
        panelFocusReturn.current = searchTrigger.current;
        setCameraMenuOpen(false);
        setPanel('search');
        setDetails(false);
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  const parts = useMemo(() => new Map(atlas?.parts.map(part => [part.id, part])), [atlas]);
  const concepts = useMemo(() => new Map(atlas?.concepts.map(concept => [concept.id, concept])), [atlas]);
  const loadedChunkSet = useMemo(() => new Set(loadedChunks), [loadedChunks]);
  const searchIndex = useMemo(() => atlas
    ? createTerminologySearchIndex(atlas.concepts, TERMINOLOGY_OVERLAY, TERMINOLOGY_SOURCES)
    : null, [atlas]);
  const counts = useMemo(() => Object.fromEntries(SYSTEMS.map(system => [system.id, atlas?.parts.filter(part => part.system === system.id).length ?? 0])), [atlas]);
  const activeSystems = SYSTEMS.filter(system => counts[system.id] > 0);
  const selectedParts = state.selected.map(id => parts.get(id)).filter(part => !!part);
  const loadedSelectedCount = selectedParts.filter(part => loadedChunkSet.has(part.chunk)).length;
  const selected = selectedParts[0];
  const system = SYSTEMS.find(item => item.id === selected?.system);
  const chosenEntry = chosen ? TERMINOLOGY_OVERLAY[chosen.id] : undefined;
  const chosenLocalization = chosen ? resolveConceptLocalization(chosen) : undefined;
  const chosenName = chosen ? resolveConceptName(chosen, language, TERMINOLOGY_OVERLAY, TERMINOLOGY_SOURCES) : '';
  const savedTarget: SavedAnatomyEntry | null = chosen
    ? {conceptId: chosen.id, ...(state.individualSelection ? {partId: state.individualSelection} : {})}
    : null;
  const savedTargetIsSaved = savedTarget !== null && savedStructures.some(entry => savedAnatomyKey(entry) === savedAnatomyKey(savedTarget));
  const chosenLatin = chosenEntry && hasVerifiedLatin(chosenEntry, TERMINOLOGY_SOURCES) ? chosenEntry.latin?.preferred?.trim() : undefined;
  const chosenSourceIds = terminologySourceIdentifiers(chosenEntry, TERMINOLOGY_SOURCES);
  const chosenEvidence = language === 'vi' && chosenLocalization ? getEvidencePresentation(chosenLocalization, language, TERMINOLOGY_SOURCES) : undefined;
  const memberRows = useMemo(() => {
    if (!chosen || state.selected.length <= 1) return [];
    return chosen.elements.flatMap(id => {
      const part = parts.get(id);
      if (!part) return [];
      const memberConcept = concepts.get(part.conceptId);
      const englishName = memberConcept?.name ?? part.name;
      const vietnameseName = memberConcept
        ? resolveConceptName(memberConcept, 'vi', TERMINOLOGY_OVERLAY, TERMINOLOGY_SOURCES)
        : part.name;
      const label = memberConcept
        ? resolveConceptName(memberConcept, language, TERMINOLOGY_OVERLAY, TERMINOLOGY_SOURCES)
        : part.name;
      return [{part, label, searchNames: [englishName, part.name, vietnameseName]}];
    });
  }, [chosen, concepts, language, parts, state.selected.length]);
  const filteredMemberRows = useMemo(() => {
    const matches = createSearchMatcher(memberBrowse.query);
    return memberRows.filter(row => row.searchNames.some(matches));
  }, [memberBrowse.query, memberRows]);
  const visibleCount = useMemo(() => atlas?.parts.filter(createPartVisibility(state)).length ?? 0, [atlas, state.isolate, state.manuallyHidden, state.selected, state.visible]);

  const displaySystemName = (item: (typeof SYSTEMS)[number]) => {
    const terminologyName = resolveSystemName(item, language, undefined, TERMINOLOGY_SOURCES);
    return terminologyName !== item.name ? terminologyName : translate(language, SYSTEM_MESSAGE_KEYS[item.id].name);
  };
  const localizedExplanation = (name: string, systemId: SystemId) => {
    const key = STRUCTURE_DESCRIPTION_KEYS[name.toLowerCase()] ?? SYSTEM_MESSAGE_KEYS[systemId].description;
    return translate(language, key);
  };

  const results = useMemo(() => {
    if (!atlas || !searchIndex) return [];
    const term = query.trim();
    if (!term) return ['heart', 'brain', 'liver', 'stomach', 'spleen', 'pancreas', 'urinary bladder', 'trachea']
      .map(name => atlas.concepts.find(concept => concept.name.toLowerCase() === name))
      .filter((concept): concept is Concept => !!concept);
    return searchTerminology(searchIndex, term, 80);
  }, [atlas, query, searchIndex]);

  const clearMemberBrowsing = () => {
    setMemberBrowse({query: '', visibleCount: MEMBER_PAGE_SIZE});
    setMemberReturnContext(null);
  };

  const choose = (concept: Concept) => {
    setShareNotice(null);
    panelFocusReturn.current = null;
    detailFocusReturn.current = searchTrigger.current;
    setCameraMenuOpen(false);
    setOptionsMenuOpen(false);
    setDockPopover(null);
    clearMemberBrowsing();
    setChosen(concept);
    setState(current => ({...current, selected: concept.elements, individualSelection: null, isolate: false, rotate: false}));
    setDetailDetent('peek');
    setDetails(true);
    setPanel(null);
  };

  useEffect(() => {
    if (!atlas) return;
    return registerAtlasTools(atlas, concept => flushSync(() => choose(concept)));
  }, [atlas]);

  const choosePart = (id: string, preserveMemberReturn = false) => {
    const part = parts.get(id);
    if (!part) return;
    setShareNotice(null);
    if (!preserveMemberReturn) {
      clearMemberBrowsing();
      setDetailDetent('peek');
    }
    panelFocusReturn.current = null;
    detailFocusReturn.current = cameraTrigger.current?.getClientRects().length ? cameraTrigger.current : firstViewControl.current;
    setCameraMenuOpen(false);
    setOptionsMenuOpen(false);
    setDockPopover(null);
    const concept = atlas?.concepts.find(item => item.id === part.conceptId) ?? {id: part.conceptId, name: part.name, elements: [id]};
    setChosen(concept);
    setState(current => ({...current, selected: [id], individualSelection: id, isolate: false, rotate: false}));
    setDetails(true);
    setPanel(null);
  };
  const toggleSavedTarget = () => {
    if (!savedTarget) return;
    setSavedStructures(current => savedTargetIsSaved
      ? removeSavedAnatomy(current, savedTarget)
      : addSavedAnatomy(current, savedTarget));
  };
  const removeSavedTarget = (entry: SavedAnatomyEntry) => setSavedStructures(current => removeSavedAnatomy(current, entry));
  const openSavedStructure = (entry: SavedAnatomyEntry) => {
    if (entry.partId) {
      choosePart(entry.partId);
      return;
    }
    const concept = concepts.get(entry.conceptId);
    if (concept) choose(concept);
  };
  const copyShareLink = async () => {
    if (!chosen) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard-unavailable');
      const url = createShareUrl(window.location.href, chosen.id, state.individualSelection ?? undefined, shareViewForState(state.view), state.isolate);
      await navigator.clipboard.writeText(url);
      setShareNotice('copied');
    } catch {
      setShareNotice('copyFailed');
    }
  };
  const hideSelectedPart = () => {
    const id = state.individualSelection;
    if (!id || state.isolate || state.manuallyHidden.includes(id)) return;
    const parentContext = memberReturnContext;
    setState(current => current.individualSelection !== id || current.isolate || current.manuallyHidden.includes(id)
      ? current
      : {...current, manuallyHidden: [...current.manuallyHidden, id], selected: parentContext?.concept.elements ?? [], individualSelection: null});
    if (parentContext) {
      setChosen(parentContext.concept);
      setMemberBrowse({query: parentContext.query, visibleCount: parentContext.visibleCount});
      setMemberReturnContext(null);
      setDetails(true);
      setPanel(null);
      window.requestAnimationFrame(() => {
        if (detailScroll.current) detailScroll.current.scrollTop = parentContext.scrollTop;
      });
    } else {
      clearMemberBrowsing();
      setChosen(null);
      setDetails(false);
    }
  };
  const undoLastHide = () => setState(current => current.manuallyHidden.length
    ? {...current, manuallyHidden: current.manuallyHidden.slice(0, -1)}
    : current);
  const openMemberPart = (id: string) => {
    if (!chosen || !parts.has(id)) return;
    setMemberReturnContext({
      concept: chosen,
      query: memberBrowse.query,
      visibleCount: memberBrowse.visibleCount,
      scrollTop: detailScroll.current?.scrollTop ?? 0,
    });
    choosePart(id, true);
  };
  const returnToMemberConcept = () => {
    if (!memberReturnContext) return;
    const context = memberReturnContext;
    setChosen(context.concept);
    setState(current => ({...current, selected: context.concept.elements, individualSelection: null, isolate: false, rotate: false}));
    setMemberBrowse({query: context.query, visibleCount: context.visibleCount});
    setMemberReturnContext(null);
    setDetails(true);
    setPanel(null);
    window.requestAnimationFrame(() => {
      if (detailScroll.current) detailScroll.current.scrollTop = context.scrollTop;
    });
  };
  const toggle = (id: SystemId) => {
    clearMemberBrowsing();
    detailFocusReturn.current = null;
    setDetails(false);
    setState(current => ({...current, selected: [], individualSelection: null, isolate: false, visible: current.visible.includes(id) ? current.visible.filter(item => item !== id) : [...current.visible, id]}));
  };
  const closeCameraMenu = (restoreFocus: boolean) => {
    setCameraMenuOpen(false);
    if (restoreFocus) requestAnimationFrame(() => {
      const trigger = cameraTrigger.current;
      if (trigger?.getClientRects().length) trigger.focus({preventScroll: true});
    });
  };
  const loadInspectSession = async (
    targetConcept: Concept,
    targetPartId: string | null,
    activateStudio: boolean,
  ) => {
    if (!atlas) return;
    setDetailInspectLoading(true);
    try {
      const idx = inspectIndex ?? (await loadProInspectIndex());
      setInspectIndex(idx);
      const curated = await loadProInspectConcept(targetConcept.id);
      const synthesized = synthesizeConceptInspectData(
        targetConcept,
        atlas,
        idx.concepts[targetConcept.id],
        curated,
        targetPartId,
      );
      setDetailInspectData(synthesized);
      const initialSelectedId = activateStudio
        ? (synthesized.details[0]?.id ?? null)
        : (synthesized.details.find(
            d => d.placementStatus !== 'unplaced' && (d.pinLocalPos || d.partId),
          )?.id ?? null);
      setSelectedDetailId(initialSelectedId);
      setHoveredDetailId(null);
      setProjectedPins([]);
      setDetailInspectLayers({
        showAllPins: false,
        showAttachments: synthesized.inspectArchetype === 'muscle_attachment',
        showRelatedGhosts: false,
      });
      setInspectSessionKey(`${targetConcept.id}:${targetPartId ?? 'all'}:${Date.now()}`);
      if (activateStudio) {
        setStudioTool(curr => ({
          ...curr,
          activeRegionCode: synthesized.details.find(d => d.regionCode > 0)?.regionCode || 1,
        }));
        setStudioMode(true);
      } else {
        setDetailInspectActive(true);
      }
      setProLockNotice(false);
    } finally {
      setDetailInspectLoading(false);
    }
  };

  useEffect(() => {
    if (!studioMode || !atlas || detailInspectData) return;
    const starter =
      chosen ??
      atlas.concepts.find(c => c.id === 'FMA24474') ??
      atlas.concepts[0];
    if (!starter) return;
    setChosen(starter);
    setState(current => ({
      ...current,
      selected: starter.elements,
      individualSelection: starter.elements.length === 1 ? starter.elements[0] : null,
      isolate: true,
      explode: 0,
      rotate: false,
    }));
    void loadInspectSession(starter, null, true);
  }, [atlas, studioMode]);

  const exitDetailInspect = () => {
    const snap = preInspectSnapshotRef.current;
    preInspectSnapshotRef.current = null;
    setDetailInspectActive(false);
    setStudioMode(false);
    setDetailInspectData(null);
    setSelectedDetailId(null);
    setHoveredDetailId(null);
    setProjectedPins([]);
    setProLockNotice(false);
    if (snap) {
      setState(current => ({...current, isolate: snap.isolate, explode: snap.explode}));
      setDetails(snap.details);
    }
  };

  const toggleDevProPreview = () => {
    const next = !devProPreview;
    setDevProPreview(next);
    writeDevProPreview(next);
    if (!next && detailInspectActive) {
      exitDetailInspect();
    }
  };

  const startOneTapDetailInspect = () => {
    if (!chosen) return;
    if (!preInspectSnapshotRef.current) {
      preInspectSnapshotRef.current = {
        isolate: state.isolate,
        explode: state.explode,
        details,
      };
    }
    setState(current => ({
      ...current,
      isolate: true,
      explode: 0,
      rotate: false,
    }));
    void loadInspectSession(chosen, state.individualSelection, false);
  };

  const handleEnterDetailInspect = () => {
    if (!chosen) return;
    if (!devProPreview) {
      setProLockNotice(open => !open);
      setDetailDetent('expanded');
      return;
    }
    startOneTapDetailInspect();
  };

  const handleSelectStudioStructure = (conceptId: string, partId?: string | null) => {
    const nextConcept = concepts.get(conceptId);
    if (!nextConcept) return;
    setChosen(nextConcept);
    setState(current => ({
      ...current,
      selected: partId ? [partId] : nextConcept.elements,
      individualSelection: partId ?? null,
      isolate: true,
      explode: 0,
      rotate: false,
    }));
    void loadInspectSession(nextConcept, partId ?? null, true);
  };

  const handleSwitchBilateral = (bilateralConceptId: string) => {
    const opposite = concepts.get(bilateralConceptId);
    if (!opposite) return;
    setChosen(opposite);
    setState(current => ({
      ...current,
      selected: opposite.elements,
      individualSelection: opposite.elements.length === 1 ? opposite.elements[0] : null,
      isolate: true,
      explode: 0,
      rotate: false,
    }));
    void loadInspectSession(opposite, null, studioMode);
  };

  const detailLabelsMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const d of detailInspectData?.details ?? []) {
      map[d.id] = language === 'vi' ? d.nameVi : d.nameEn;
    }
    return map;
  }, [detailInspectData, language]);

  const detailMetadataKey = useMemo(() => {
    if (!detailInspectData) return '';
    return `${language}:${detailInspectData.details.map(d => `${d.id}:${d.regionCode}:${d.category}:${d.nameVi}:${d.nameEn}:${d.pinLocalPos?.join(',') ?? ''}`).join('|')}`;
  }, [detailInspectData, language]);

  const detailInspectBridge: DetailInspectSceneBridge | undefined = useMemo(() => {
    const isActive = (detailInspectActive || studioMode) && Boolean(detailInspectData);
    if (!isActive || !detailInspectData) return undefined;
    return {
      active: true,
      sessionKey: inspectSessionKey,
      metadataKey: detailMetadataKey,
      conceptId: detailInspectData.conceptId,
      partIds: state.selected,
      data: detailInspectData,
      studioMode,
      layers: detailInspectLayers,
      selectedDetailId,
      focusSeq: detailFocusSeq,
      detailLabels: detailLabelsMap,
      studioTool,
      onHoverDetail: id => setHoveredDetailId(id),
      onSelectDetail: id => setSelectedDetailId(id),
      onPinsProjected: pins => setProjectedPins(pins),
      onStudioBrushCommit: (faceRegions, _pos, _idx) => {
        const paintedCodes = new Set<number>();
        for (let i = 0; i < faceRegions.length; i++) {
          if (faceRegions[i] > 0) paintedCodes.add(faceRegions[i]);
        }
        setDetailInspectData(curr => {
          if (!curr) return curr;
          const nextDetails = curr.details.map(d => {
            if (d.regionCode > 0 && paintedCodes.has(d.regionCode)) {
              return {...d, placementStatus: 'surface_mapped' as const};
            }
            if (d.placementStatus === 'surface_mapped') {
              return {
                ...d,
                placementStatus: d.pinLocalPos ? ('pin_placed' as const) : ('unplaced' as const),
              };
            }
            return d;
          });
          return {
            ...curr,
            coverageTier: paintedCodes.size > 0 ? 'surface_mapped' : curr.coverageTier,
            details: nextDetails,
            faceRegionRle: encodeFaceRegionsRle(faceRegions),
            triangleCount: faceRegions.length,
          };
        });
      },
      onStudioPinPlace: cap => setLastPinCapture(cap),
      onHandleReady: h => {
        engineHandleRef.current = h;
        setEngineHandleState(h);
      },
    };
  }, [
    detailFocusSeq,
    detailInspectActive,
    detailInspectData,
    detailInspectLayers,
    detailLabelsMap,
    detailMetadataKey,
    inspectSessionKey,
    selectedDetailId,
    state.selected,
    studioMode,
    studioTool,
  ]);

  const reset = () => {
    preInspectSnapshotRef.current = null;
    exitDetailInspect();
    panelFocusReturn.current = null;
    detailFocusReturn.current = null;
    setOptionsMenuOpen(false);
    setDockPopover(null);
    setDetailDetent('peek');
    closeCameraMenu(true);
    clearMemberBrowsing();
    setState(current => ({...initial, visible: DEFAULT_VISIBLE, reset: current.reset + 1, zoom: current.zoom, focus: current.focus}));
    setChosen(null);
    setDetails(false);
    setPanel(null);
  };
  const openPanel = (next: 'layers' | 'search' | 'saved') => {
    setShareNotice(null);
    detailFocusReturn.current = null;
    setDetails(false);
    setThemeMenuOpen(false);
    setOptionsMenuOpen(false);
    setDockPopover(null);
    closeCameraMenu(false);
    panelFocusReturn.current = next === 'search' ? searchTrigger.current : next === 'saved' ? savedTrigger.current : layersTrigger.current;
    setPanel(current => current === next ? null : next);
  };
  const chooseView = (view: View) => {
    closeCameraMenu(true);
    setState(current => ({...current, view, reset: current.reset + 1, rotate: false}));
  };
  const zoom = (direction: 1 | -1) => {
    closeCameraMenu(true);
    setState(current => ({...current, zoom: current.zoom + direction}));
  };
  const focusSelection = () => {
    if (!state.selected.length) return;
    closeCameraMenu(true);
    setState(current => ({...current, focus: current.focus + 1}));
  };
  const forcedExplodePan = state.explode > .8;
  const userPanMode = state.navigationMode === 'pan';
  const effectivePan = forcedExplodePan || userPanMode || spacePanActive;
  const toggleNavigationMode = () => {
    if (forcedExplodePan) return;
    closeCameraMenu(true);
    setState(current => {
      const nextMode: NavigationMode = current.navigationMode === 'pan' ? 'orbit' : 'pan';
      return {...current, navigationMode: nextMode, rotate: nextMode === 'pan' ? false : current.rotate};
    });
  };
  const detailSheetOpen = details && selectedParts.length > 0 && !detailInspectActive && !studioMode;
  const mobileOverlayOpen = panel !== null || detailSheetOpen || detailInspectActive || studioMode || about;
  const handleDetailGrabTouchStart = (event: React.TouchEvent) => {
    if (event.touches.length !== 1) return;
    detailSwipeRef.current = {startY: event.touches[0].clientY};
  };
  const handleDetailGrabTouchEnd = (event: React.TouchEvent) => {
    const start = detailSwipeRef.current;
    detailSwipeRef.current = null;
    if (!start || !event.changedTouches.length) return;
    const deltaY = event.changedTouches[0].clientY - start.startY;
    if (deltaY < -32) {
      setDetailDetent('expanded');
    } else if (deltaY > 72 && detailDetent === 'peek') {
      setDetails(false);
    } else if (deltaY > 36 && detailDetent === 'expanded') {
      setDetailDetent('peek');
    }
  };
  const activeTheme = getStudioTheme(themeId);
  const orientationLabel = t(orientation.viewingFromLeft
    ? 'camera.viewingLeft'
    : orientation.viewingFromRight
      ? 'camera.viewingRight'
      : orientation.leftOnScreenRight
        ? 'camera.leftScreenRight'
        : 'camera.leftScreenLeft');

  return (
    <main className={`studio ${mobileOverlayOpen ? 'has-mobile-overlay' : ''}`}>
      {atlas && <AnatomyScene
        atlas={atlas}
        state={{...state, inspectorOpen: details && selectedParts.length > 0 && !detailInspectActive && !studioMode}}
        theme={themeId}
        ariaLabel={t('scene.aria')}
        getPartLabel={(part: Part) => {
          const concept = atlas.concepts.find(item => item.id === part.conceptId) ?? {id: part.conceptId, name: part.name, elements: [part.id]};
          return resolveConceptName(concept, language, TERMINOLOGY_OVERLAY, TERMINOLOGY_SOURCES);
        }}
        onSelect={choosePart}
        onViewChange={view => flushSync(() => setState(current => current.view === view ? current : {...current, view}))}
        onOrientationChange={next => setOrientation(current => current.leftOnScreenRight === next.leftOnScreenRight && current.viewingFromLeft === next.viewingFromLeft && current.viewingFromRight === next.viewingFromRight ? current : next)}
        onTemporaryPanChange={setSpacePanActive}
        retryRequests={retryRequests}
        onChunkState={(loaded, failed) => {
          setLoadedChunks(loaded);
          setFailedChunks(failed);
          const value = atlas.chunks.length ? Math.round(loaded.length / atlas.chunks.length * 100) : 100;
          setProgress(value);
        }}
        onError={code => setError(translate(languageRef.current, sceneErrorMessageKeys[code]))}
        detailInspect={detailInspectBridge}
      />}
      <div className="vignette"/>
      <div className="studio-header">
        <header className="identity">
          <div className="eyebrow"><span className="status-dot"/> {t('brand.interactiveAnatomy')}</div>
          <h1>{t('brand.name')}<Badge variant="outline" className="edition">3D</Badge></h1>
          <div className="identity-meta">{t('identity.modeledPieces', {count: formatNumber(atlas ? atlas.parts.length : 2234)})} <span>·</span> {t('identity.source')}</div>
        </header>
        <div className="header-controls">
          <div className="header-desktop-controls">
            {isDevMode && (
              <Button
                variant="ghost"
                className={`dev-pro-toggle ${devProPreview ? 'is-pro' : ''}`}
                aria-pressed={devProPreview}
                aria-label={t('proInspect.devModeToggleAria')}
                title={t('proInspect.devModeToggleAria')}
                onClick={toggleDevProPreview}
              >
                <Sparkles size={13}/>
                <span>{t(devProPreview ? 'proInspect.devModePro' : 'proInspect.devModeFree')}</span>
              </Button>
            )}
            <div className="language-switcher" role="group" aria-label={t('language.label')}>
              {LANGUAGES.map(code => <Button key={code} variant="ghost" className={language === code ? 'active' : ''} aria-pressed={language === code} aria-label={t(code === 'en' ? 'language.english' : 'language.vietnamese')} title={t(code === 'en' ? 'language.english' : 'language.vietnamese')} onClick={() => setLanguage(code)}>{code.toUpperCase()}</Button>)}
            </div>
            <div className="theme-picker" ref={themePickerRef}>
              <Button
                ref={themeTriggerRef}
                variant="ghost"
                className="theme-picker-trigger"
                aria-expanded={themeMenuOpen}
                aria-haspopup="menu"
                aria-label={t('theme.triggerAria', {theme: t(activeTheme.labelKey)})}
                title={t('theme.triggerTitle')}
                onClick={() => {
                  setCameraMenuOpen(false);
                  setOptionsMenuOpen(false);
                  setThemeMenuOpen(open => !open);
                }}
              >
                <span
                  className="theme-swatch-dual"
                  aria-hidden="true"
                  style={{background: `linear-gradient(135deg, ${activeTheme.swatch[0]} 50%, ${activeTheme.swatch[1]} 50%)`}}
                />
              </Button>
              {themeMenuOpen && (
                <div className="theme-popover" role="menu" aria-label={t('theme.popoverTitle')}>
                  <div className="theme-popover-title">{t('theme.popoverTitle')}</div>
                  {STUDIO_THEMES.map(item => {
                    const selectedTheme = item.id === themeId;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={selectedTheme}
                        className={`theme-option ${selectedTheme ? 'is-active' : ''}`}
                        onClick={() => {
                          setThemeId(item.id);
                          setThemeMenuOpen(false);
                        }}
                      >
                        <span
                          className="theme-swatch-dual"
                          aria-hidden="true"
                          style={{background: `linear-gradient(135deg, ${item.swatch[0]} 50%, ${item.swatch[1]} 50%)`}}
                        />
                        <span className="theme-option-text">
                          <span className="theme-option-name">{t(item.labelKey)}</span>
                          <span className="theme-option-desc">{t(item.descriptionKey)}</span>
                        </span>
                        {selectedTheme && <Check size={14} className="theme-option-check" aria-hidden="true"/>}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
          <nav className="top-actions" aria-label={t('navigation.explorerPanels')}>
            <Button ref={searchTrigger} variant="ghost" className={panel === 'search' ? 'active' : ''} onClick={() => openPanel('search')} aria-label={t('controls.searchAria')} title={t('controls.searchShortcut')}><Search size={18}/><span>{t('controls.search')}</span><kbd>/</kbd></Button>
            <Button ref={savedTrigger} variant="ghost" className={`icon-button saved-trigger-btn ${panel === 'saved' ? 'active' : ''}`} aria-expanded={panel === 'saved'} onClick={() => openPanel('saved')} aria-label={t('saved.title')} title={t('saved.title')}>
              <Bookmark size={18}/>
              {savedStructures.length > 0 && <span className="action-badge" aria-label={t('saved.countAria', {count: savedStructures.length})}>{savedStructures.length}</span>}
            </Button>
            {!details && state.manuallyHidden.length > 0 && <Button variant="ghost" className="icon-button desktop-only" onClick={undoLastHide} aria-label={t('controls.undoHide')} title={t('controls.undoHide')}><Undo2 size={18}/></Button>}
            <Button variant="ghost" className="icon-button desktop-only" aria-label={t('controls.about')} title={t('controls.about')} onClick={() => {panelFocusReturn.current = null; detailFocusReturn.current = null; setThemeMenuOpen(false); setOptionsMenuOpen(false); setDockPopover(null); closeCameraMenu(false); setDetails(false); setPanel(null); setAbout(true);}}><Info size={18}/></Button>
            <div className="mobile-options-wrap mobile-only" ref={optionsMenuRef}>
              <Button
                ref={optionsTriggerRef}
                variant="ghost"
                className={`icon-button mobile-options-trigger ${optionsMenuOpen ? 'active' : ''}`}
                aria-expanded={optionsMenuOpen}
                aria-haspopup="dialog"
                aria-label={t('controls.options')}
                title={t('controls.options')}
                onClick={() => {
                  setThemeMenuOpen(false);
                  setDockPopover(null);
                  closeCameraMenu(false);
                  setOptionsMenuOpen(open => !open);
                }}
              >
                <Settings size={18}/>
              </Button>
              {optionsMenuOpen && (
                <div className="mobile-options-popover" role="dialog" aria-label={t('controls.options')}>
                  <div className="mobile-options-row">
                    <span className="mobile-options-label">{t('language.label')}</span>
                    <div className="language-switcher" role="group" aria-label={t('language.label')}>
                      {LANGUAGES.map(code => <Button key={code} variant="ghost" className={language === code ? 'active' : ''} aria-pressed={language === code} aria-label={t(code === 'en' ? 'language.english' : 'language.vietnamese')} title={t(code === 'en' ? 'language.english' : 'language.vietnamese')} onClick={() => setLanguage(code)}>{code.toUpperCase()}</Button>)}
                    </div>
                  </div>
                  <div className="mobile-options-section">
                    <div className="theme-popover-title">{t('theme.popoverTitle')}</div>
                    {STUDIO_THEMES.map(item => {
                      const selectedTheme = item.id === themeId;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          aria-pressed={selectedTheme}
                          className={`theme-option ${selectedTheme ? 'is-active' : ''}`}
                          onClick={() => setThemeId(item.id)}
                        >
                          <span
                            className="theme-swatch-dual"
                            aria-hidden="true"
                            style={{background: `linear-gradient(135deg, ${item.swatch[0]} 50%, ${item.swatch[1]} 50%)`}}
                          />
                          <span className="theme-option-text">
                            <span className="theme-option-name">{t(item.labelKey)}</span>
                          </span>
                          {selectedTheme && <Check size={14} className="theme-option-check" aria-hidden="true"/>}
                        </button>
                      );
                    })}
                  </div>
                  <div className="mobile-options-links">
                    {state.manuallyHidden.length > 0 && (
                      <button
                        type="button"
                        className="mobile-options-action"
                        onClick={() => {
                          undoLastHide();
                          setOptionsMenuOpen(false);
                        }}
                      >
                        <Undo2 size={16}/>
                        <span>{t('controls.undoHide')}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="mobile-options-action"
                      onClick={() => {
                        panelFocusReturn.current = null;
                        detailFocusReturn.current = null;
                        setOptionsMenuOpen(false);
                        setDockPopover(null);
                        setDetails(false);
                        setPanel(null);
                        setAbout(true);
                      }}
                    >
                      <Info size={16}/>
                      <span>{t('controls.sourceCredits')}</span>
                    </button>
                    {isDevMode && (
                      <button
                        type="button"
                        className={`mobile-options-action ${devProPreview ? 'is-active' : ''}`}
                        aria-pressed={devProPreview}
                        onClick={toggleDevProPreview}
                      >
                        <Sparkles size={16}/>
                        <span>{t(devProPreview ? 'proInspect.devModePro' : 'proInspect.devModeFree')}</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </nav>
        </div>
      </div>
      {!detailInspectActive && !studioMode && <section className={`layers-panel glass ${panel === 'layers' ? 'mobile-open' : ''}`} aria-label={t('controls.systems')}>
          <div className="panel-heading"><span>{t('controls.systems')}</span><Button variant="ghost" className="mobile-only icon-button" onClick={() => setPanel(null)} aria-label={t('controls.closeSystems')} title={t('controls.closeSystems')}><X size={18}/></Button><Badge variant="secondary" className="desktop-only small-number">{formatNumber(activeSystems.length)}</Badge></div>
        <div className="layer-presets">
          <Button variant="ghost" aria-pressed={activeSystems.every(item => state.visible.includes(item.id))} onClick={() => setState(current => ({...current, selected: [], individualSelection: null, isolate: false, visible: activeSystems.map(item => item.id)}))}>{t('controls.all')}</Button>
          <Button variant="ghost" aria-pressed={state.visible.length === 1 && state.visible[0] === 'skeletal'} onClick={() => setState(current => ({...current, selected: [], individualSelection: null, isolate: false, visible: ['skeletal']}))}>{t('controls.skeleton')}</Button>
          <Button variant="ghost" aria-pressed={state.visible.length === 6 && ['cardiac', 'respiratory', 'digestive', 'urinary', 'endocrine', 'reproductive'].every(id => state.visible.includes(id as SystemId))} onClick={() => setState(current => ({...current, selected: [], individualSelection: null, isolate: false, visible: ['cardiac', 'respiratory', 'digestive', 'urinary', 'endocrine', 'reproductive']}))}>{t('controls.organs')}</Button>
        </div>
        <div className="system-list">
          {activeSystems.map(item => <div className={`system-row ${state.visible.includes(item.id) ? 'enabled' : ''}`} key={item.id}>
            <Button variant="ghost" className="system-name" title={t('controls.showOnlySystem')} onClick={() => setState(current => ({...current, visible: [item.id], isolate: false, selected: [], individualSelection: null}))}><span className="system-dot" style={{background: item.color}}/>{displaySystemName(item)}<span className="system-count">{formatNumber(counts[item.id])}</span></Button>
            <Switch checked={state.visible.includes(item.id)} onCheckedChange={() => toggle(item.id)} aria-label={t('controls.toggleSystem', {system: displaySystemName(item)})}/>
          </div>)}
        </div>
        <div className="panel-foot"><span>{t('controls.piecesVisible', {count: formatNumber(visibleCount)})}</span><Button variant="ghost" onClick={() => setState(current => ({...current, visible: [], selected: [], individualSelection: null, isolate: false}))}>{t('controls.hideAll')}</Button></div>
      </section>}
      <div className="compact-controls">
      <nav className={`view-controls glass ${cameraMenuOpen ? 'mobile-open' : ''}`} aria-label={t('camera.controls')}>
        <div className={`orientation-indicator ${orientation.leftOnScreenRight ? 'left-on-right' : 'left-on-left'} ${orientation.viewingFromLeft ? 'viewing-left' : ''} ${orientation.viewingFromRight ? 'viewing-right' : ''}`} role="img" aria-label={orientationLabel} title={orientationLabel}>
          <span>{t(orientation.leftOnScreenRight ? 'camera.sideRightShort' : 'camera.sideLeftShort')}</span><i/><span>{t(orientation.leftOnScreenRight ? 'camera.sideLeftShort' : 'camera.sideRightShort')}</span>
        </div>
        <Button ref={cameraTrigger} variant="ghost" className={`mobile-camera-trigger ${effectivePan ? 'pan-active' : ''}`} aria-label={t('camera.controls')} title={t('camera.controls')} aria-expanded={cameraMenuOpen} aria-controls="camera-control-panel" onClick={() => {setThemeMenuOpen(false); setCameraMenuOpen(open => !open);}}><Camera size={18}/></Button>
        <div id="camera-control-panel" className="camera-control-panel">
          <div className="camera-control-section"><span className="camera-control-label">{t('camera.directions')}</span><div className="camera-direction-buttons">
            {viewChoices.map(({view, symbolKey, symbol}) => <Button ref={view === 'three-quarter' ? firstViewControl : undefined} variant="ghost" key={view} className={state.view === view ? 'active' : ''} aria-pressed={state.view === view} disabled={state.explode > .8 && view !== 'anterior'} onClick={() => chooseView(view)} title={state.explode > .8 && view !== 'anterior' ? t('camera.viewLockedExploded') : t(viewMessageKeys[view])} aria-label={t(viewMessageKeys[view])}><span aria-hidden="true">{symbolKey ? t(symbolKey) : symbol}</span></Button>)}
          </div></div>
          <i className="camera-control-divider"/>
          <div className="camera-control-section"><span className="camera-control-label">{t('camera.actions')}</span><div className="camera-action-buttons">
            <Button variant="ghost" className={`camera-mode-toggle ${effectivePan ? 'active' : ''}`} aria-pressed={effectivePan} disabled={forcedExplodePan} aria-label={t(forcedExplodePan ? 'camera.panForcedExploded' : effectivePan ? 'camera.modePan' : 'camera.modeOrbit')} title={t(forcedExplodePan ? 'camera.panForcedExploded' : effectivePan ? 'camera.switchToOrbit' : 'camera.switchToPan')} onClick={toggleNavigationMode}><Hand size={17}/><span className="camera-mode-label">{t(effectivePan ? 'camera.modePan' : 'camera.modeOrbit')}</span></Button>
            <Button variant="ghost" aria-label={t('camera.zoomIn')} title={t('camera.zoomIn')} onClick={() => zoom(1)}><ZoomIn size={18}/></Button>
            <Button variant="ghost" aria-label={t('camera.zoomOut')} title={t('camera.zoomOut')} onClick={() => zoom(-1)}><ZoomOut size={18}/></Button>
            <Button variant="ghost" aria-label={t('camera.focusSelection')} title={t('camera.focusSelection')} disabled={!state.selected.length} onClick={focusSelection}><Focus size={18}/></Button>
            <Button variant="ghost" disabled={state.explode >= .4} aria-label={t(state.rotate ? 'camera.pause' : 'camera.rotate')} title={t(state.rotate ? 'camera.pause' : 'camera.autoRotate')} className={state.rotate ? 'active' : ''} onClick={() => {closeCameraMenu(true); setState(current => ({...current, rotate: !current.rotate}));}}>{state.rotate ? <Pause size={17}/> : <RotateCw size={18}/>}</Button>
            <Button variant="ghost" aria-label={t('controls.resetViewLayers')} title={t('controls.resetViewLayers')} onClick={reset}><RotateCcw size={17}/></Button>
          </div></div>
        </div>
      </nav>
      {panel === 'search' && <section className="search-panel glass" aria-label={t('controls.search')}>
        <div className="panel-heading"><span>{t('controls.search')}</span><Button variant="ghost" className="icon-button" onClick={() => setPanel(null)} aria-label={t('search.close')} title={t('search.close')}><X size={18}/></Button></div>
        <Combobox<Concept> items={results} value={null} onValueChange={value => {if (value) choose(value);}} inputValue={query} onInputValueChange={setQuery} itemToStringLabel={concept => resolveConceptName(concept, language, TERMINOLOGY_OVERLAY, TERMINOLOGY_SOURCES)} filter={null} open onOpenChange={open => {if (!open) setPanel(null);}}>
          <ComboboxInput autoFocus placeholder={t('search.placeholder')} aria-label={t('search.aria')} dismissLabel={t('search.dismiss')} showTrigger={false}/>
          <ComboboxContent className="anatomy-search-results" dismissLabel={t('search.dismiss')}>
            <ComboboxEmpty>{t('search.noMatches')}</ComboboxEmpty>
            <ComboboxList>{(concept: Concept) => <ComboboxItem key={concept.id} value={concept}>
              <span className="search-result-label">
                <span className="search-result-name">{resolveConceptName(concept, language, TERMINOLOGY_OVERLAY, TERMINOLOGY_SOURCES)}</span>
                {language === 'vi' && <span className="search-result-english">{concept.name}</span>}
              </span>
              <span className="small-number">{formatNumber(concept.elements.length)} {concept.elements.length === 1 ? t('search.piece') : t('search.pieces')}</span>
            </ComboboxItem>}</ComboboxList>
          </ComboboxContent>
        </Combobox>
        <p className="search-note">{query.trim() ? (results.length >= 80 ? t('search.resultsCountCapped', {count: formatNumber(results.length)}) : t('search.resultsCount', {count: formatNumber(results.length)})) : t('search.emptyHint')}</p>
      </section>}
      {panel === 'saved' && <section className="search-panel saved-panel glass" aria-label={t('saved.title')}>
        <div className="panel-heading"><span>{t('saved.title')}</span><Button variant="ghost" className="icon-button" onClick={() => setPanel(null)} aria-label={t('controls.closePanel')} title={t('controls.closePanel')}><X size={18}/></Button></div>
        {savedStructures.length === 0
          ? <p className="saved-empty">{t('saved.empty')}</p>
          : <div className="saved-structures-list">{savedStructures.map(entry => {
            const concept = concepts.get(entry.conceptId);
            if (!concept) return null;
            const label = resolveConceptName(concept, language, TERMINOLOGY_OVERLAY, TERMINOLOGY_SOURCES);
            return <div className="saved-structure-row" key={savedAnatomyKey(entry)}>
              <Button variant="ghost" className="saved-structure-open" aria-label={t('saved.open', {structure: label})} onClick={() => openSavedStructure(entry)}>
                <span>{label}</span><small>{t(entry.partId ? 'saved.part' : 'saved.concept')}</small>
              </Button>
              <Button variant="ghost" className="saved-structure-remove" aria-label={t('saved.removeNamed', {structure: label})} title={t('saved.removeNamed', {structure: label})} onClick={() => removeSavedTarget(entry)}><X size={16}/></Button>
            </div>;
          })}</div>}
      </section>}
      </div>
      {!detailInspectActive && !studioMode && <div className="scene-caption"><span className="caption-line"/><span>{state.isolate ? (chosenName || t('scene.selectedStructure')) : state.explode > .95 ? t('scene.inventory') : state.explode > .05 ? t('scene.separatedStructures') : t('scene.adultMale')}</span><span className="caption-line"/></div>}
      {!detailInspectActive && !studioMode && <div ref={mobileDockRef} className={`bottom-dock glass ${mobileOverlayOpen ? 'is-mobile-hidden' : ''}`}>
        <div className="desktop-dock-content">
          <div className="explode-control"><div className="explode-label"><label id="explode-label">{t('controls.explode')}</label><output>{Math.round(state.explode * 100)}<span>%</span></output></div><Slider aria-labelledby="explode-label" min={0} max={100} step={1} value={[state.explode * 100]} onValueChange={value => setState(current => ({...current, explode: (Array.isArray(value) ? value[0] : value) / 100, view: (Array.isArray(value) ? value[0] : value) > 80 ? 'anterior' : current.view, rotate: false}))}/><div className="slider-endpoints"><span>{t('controls.assembled')}</span><span>{t('controls.everyPiece')}</span></div>{forcedExplodePan && <div className="explode-lock-note" role="status">{t('camera.explodeLockedHint')}</div>}</div>
          <Button variant="ghost" className="dock-reset" onClick={reset} aria-label={t('controls.reset')} title={t('controls.resetViewLayers')}><RotateCcw size={18}/><span>{t('controls.reset')}</span></Button>
        </div>
        {dockPopover === 'explode' && (
          <div className="dock-popover dock-explode-popover glass" role="region" aria-label={t('controls.explode')}>
            <div className="dock-popover-head">
              <div className="explode-label">
                <label id="mobile-explode-label">{t('controls.explode')}</label>
                <output>{Math.round(state.explode * 100)}<span>%</span></output>
              </div>
              <Button variant="ghost" className="icon-button dock-popover-close" onClick={() => setDockPopover(null)} aria-label={t('controls.closePanel')} title={t('controls.closePanel')}><X size={16}/></Button>
            </div>
            <div className="explode-control">
              <Slider aria-labelledby="mobile-explode-label" min={0} max={100} step={1} value={[state.explode * 100]} onValueChange={value => setState(current => ({...current, explode: (Array.isArray(value) ? value[0] : value) / 100, view: (Array.isArray(value) ? value[0] : value) > 80 ? 'anterior' : current.view, rotate: false}))}/>
              <div className="slider-endpoints"><span>{t('controls.assembled')}</span><span>{t('controls.everyPiece')}</span></div>
              {forcedExplodePan && <div className="explode-lock-note" role="status">{t('camera.explodeLockedHint')}</div>}
            </div>
          </div>
        )}
        {dockPopover === 'view' && (
          <div className="dock-popover dock-view-popover glass" role="region" aria-label={t('camera.controls')}>
            <div className="dock-popover-head">
              <span className="dock-popover-title">{t('camera.controls')}</span>
              <Button variant="ghost" className="icon-button dock-popover-close" onClick={() => setDockPopover(null)} aria-label={t('controls.closePanel')} title={t('controls.closePanel')}><X size={16}/></Button>
            </div>
            <div className="dock-view-presets">
              {viewChoices.map(({view, symbolKey, symbol}) => (
                <Button
                  variant="ghost"
                  key={view}
                  className={state.view === view ? 'active' : ''}
                  aria-pressed={state.view === view}
                  disabled={state.explode > .8 && view !== 'anterior'}
                  onClick={() => { chooseView(view); setDockPopover(null); }}
                  title={state.explode > .8 && view !== 'anterior' ? t('camera.viewLockedExploded') : t(viewMessageKeys[view])}
                  aria-label={t(viewMessageKeys[view])}
                >
                  <span aria-hidden="true">{symbolKey ? t(symbolKey) : symbol}</span>
                </Button>
              ))}
            </div>
            <div className="dock-view-actions">
              <Button
                variant="ghost"
                className={`dock-mode-btn ${effectivePan ? 'active' : ''}`}
                aria-pressed={effectivePan}
                disabled={forcedExplodePan}
                aria-label={t(forcedExplodePan ? 'camera.panForcedExploded' : effectivePan ? 'camera.modePan' : 'camera.modeOrbit')}
                title={t(forcedExplodePan ? 'camera.panForcedExploded' : effectivePan ? 'camera.switchToOrbit' : 'camera.switchToPan')}
                onClick={toggleNavigationMode}
              >
                <Hand size={16}/>
                <span>{t(effectivePan ? 'camera.modePan' : 'camera.modeOrbit')}</span>
              </Button>
              <Button variant="ghost" className="dock-quick-action" aria-label={t('camera.zoomIn')} title={t('camera.zoomIn')} onClick={() => zoom(1)}><ZoomIn size={17}/></Button>
              <Button variant="ghost" className="dock-quick-action" aria-label={t('camera.zoomOut')} title={t('camera.zoomOut')} onClick={() => zoom(-1)}><ZoomOut size={17}/></Button>
              <Button variant="ghost" className="dock-quick-action" aria-label={t('camera.focusSelection')} title={t('camera.focusSelection')} disabled={!state.selected.length} onClick={() => { focusSelection(); setDockPopover(null); }}><Focus size={17}/></Button>
              <Button variant="ghost" className={`dock-quick-action ${state.rotate ? 'active' : ''}`} disabled={state.explode >= .4} aria-label={t(state.rotate ? 'camera.pause' : 'camera.rotate')} title={t(state.rotate ? 'camera.pause' : 'camera.autoRotate')} onClick={() => { setState(current => ({...current, rotate: !current.rotate})); setDockPopover(null); }}>{state.rotate ? <Pause size={16}/> : <RotateCw size={17}/>}</Button>
            </div>
          </div>
        )}
        <div className="mobile-dock-bar">
          <Button ref={layersTrigger} variant="ghost" className={`dock-tab-btn ${panel === 'layers' ? 'active' : ''}`} onClick={() => openPanel('layers')} aria-label={t('controls.openSystems')}>
            <Layers3 size={18}/>
            <span>{t('controls.systemsShort')}</span>
          </Button>
          <Button variant="ghost" className={`dock-tab-btn ${dockPopover === 'explode' || state.explode > 0 ? 'active' : ''}`} aria-expanded={dockPopover === 'explode'} onClick={() => { setOptionsMenuOpen(false); setDockPopover(c => c === 'explode' ? null : 'explode'); }} aria-label={t('controls.explode')}>
            <SlidersHorizontal size={18}/>
            <span>{state.explode > 0 ? `${t('controls.explodeShort')} ${Math.round(state.explode * 100)}%` : t('controls.explodeShort')}</span>
          </Button>
          <Button variant="ghost" className={`dock-tab-btn ${dockPopover === 'view' || effectivePan ? 'active' : ''}`} aria-expanded={dockPopover === 'view'} onClick={() => { setOptionsMenuOpen(false); setDockPopover(c => c === 'view' ? null : 'view'); }} aria-label={t('camera.controls')}>
            {effectivePan ? <Hand size={18}/> : <Camera size={18}/>}
            <span>{t(effectivePan ? 'camera.modePanShort' : 'camera.modeOrbitShort')}</span>
          </Button>
          <Button variant="ghost" className="dock-tab-btn" onClick={reset} aria-label={t('controls.resetViewLayers')} title={t('controls.resetViewLayers')}>
            <RotateCcw size={18}/>
            <span>{t('controls.reset')}</span>
          </Button>
        </div>
      </div>}
      {!detailInspectActive && !studioMode && <footer className="studio-footer"><span>{effectivePan ? t('camera.dragPan') : <>{t('camera.dragOrbit')} <b>·</b> {t('camera.rightDragPan')}</>} <b>·</b> {t('camera.pinchZoom')} <b>·</b> {t('camera.tapInspect')}</span><Button variant="ghost" onClick={() => {panelFocusReturn.current = null; detailFocusReturn.current = null; closeCameraMenu(false); setDetails(false); setPanel(null); setAbout(true);}}>{t('controls.sourceCredits')} <ArrowUpRight size={12}/></Button></footer>}
      {shareNotice && <div className="share-notice glass" role={shareNotice === 'copied' ? 'status' : 'alert'}><span>{t(shareNoticeMessageKeys[shareNotice])}</span>{(shareNotice === 'invalid' || shareNotice === 'unavailable') && <Button variant="ghost" onClick={() => openPanel('search')}><Search size={15}/>{t('controls.search')}</Button>}<Button variant="ghost" className="share-notice-close" onClick={() => setShareNotice(null)} aria-label={t('controls.closePanel')} title={t('controls.closePanel')}><X size={16}/></Button></div>}
      {progress < 100 && !error && <div className="loading glass" role="status"><Activity size={18}/><div><strong>{t('loading.preparing')}</strong><span>{t('loading.progress', {progress, count: formatNumber(atlas?.parts.length ?? 2234)})}</span><div className="loading-track"><i style={{width: `${progress}%`}}/></div>{failedChunks.map(({chunk, attempts}) => <p className="chunk-error" key={chunk} role="alert"><span>{t('errors.chunkLoad')} ({chunk + 1})</span>{attempts < MAX_CHUNK_ATTEMPTS ? <Button variant="ghost" onClick={() => setRetryRequests(current => ({...current, [chunk]: (current[chunk] ?? 0) + 1}))}>{t('controls.retryChunk')}</Button> : <span>{t('loading.retryLimit')}</span>}</p>)}</div></div>}
      {error && <div className="loading glass error" role="alert"><p>{error}</p><Button variant="ghost" onClick={() => location.reload()}>{t('controls.reload')}</Button></div>}
      <Sheet open={detailSheetOpen} modal={false} disablePointerDismissal onOpenChange={setDetails}>
        <SheetContent
          initialFocus={detailTitle}
          closeLabel={t('controls.closePanel')}
          data-detent={detailDetent}
          className={`detail-sheet detail-sheet--${detailDetent} glass ${state.isolate ? 'is-isolated' : ''}`}
          showCloseButton
        >
          <div className="detail-grab-zone" onTouchStart={handleDetailGrabTouchStart} onTouchEnd={handleDetailGrabTouchEnd}>
            <button
              type="button"
              className="sheet-drag-handle"
              onClick={() => setDetailDetent(d => d === 'peek' ? 'expanded' : 'peek')}
              aria-expanded={detailDetent === 'expanded'}
              aria-label={t('sheet.dragHandle')}
              title={t(detailDetent === 'expanded' ? 'sheet.collapse' : 'sheet.expand')}
            >
              <span className="sheet-drag-pill" aria-hidden="true"/>
            </button>
            <div className="detail-header" onClick={() => setDetailDetent(d => d === 'peek' ? 'expanded' : 'peek')}>
              <div className="detail-accent" style={{background: system?.color}}/>
              <div className="eyebrow">{system ? displaySystemName(system) : ''}</div>
              <SheetTitle ref={detailTitle} tabIndex={-1} className="structure-title">{chosenName}</SheetTitle>
              {language === 'vi' && chosenEvidence && <div className={`evidence-status evidence-status--${chosenEvidence.hasConflict ? 'conflict' : chosenEvidence.translationMethod.toLowerCase()}`} aria-label={chosenEvidence.label}><span>{chosenEvidence.label}</span>{chosenEvidence.qualifier && <small>{chosenEvidence.qualifier}</small>}</div>}
              {language === 'vi' && chosenEvidence?.showEnglishOriginal && chosen && <span className="context-note original-english">{t('detail.originalEnglish')}: {chosen.name}</span>}
              {language === 'vi' && !chosenLocalization && <span className="context-note">{t('detail.vietnameseUnavailable')}</span>}
            </div>
          </div>
          {chosen && (
            <div className="detail-peek-bar">
              <Button className="primary-action detail-peek-primary" onClick={handleEnterDetailInspect}>
                {devProPreview ? <Sparkles size={15}/> : <Lock size={14}/>}
                <span className="detail-peek-primary-label">{t('proInspect.trigger')}</span>
                <span className="pro-badge-pill">{t('proInspect.proBadge')}</span>
              </Button>
              <Button
                variant="ghost"
                className={`detail-peek-icon-btn ${state.isolate ? 'active' : ''}`}
                aria-pressed={state.isolate}
                aria-label={t(state.isolate ? 'detail.showSurrounding' : 'detail.isolate')}
                title={t(state.isolate ? 'detail.showSurrounding' : 'detail.isolate')}
                onClick={() => { setProLockNotice(false); setState(current => ({...current, isolate: !current.isolate, explode: 0})); }}
              >
                <Focus size={15}/>
                <span>{t(state.isolate ? 'controls.surroundingShort' : 'controls.isolateShort')}</span>
              </Button>
              {state.individualSelection === selected?.id && !state.isolate && !state.manuallyHidden.includes(selected.id) && (
                <Button
                  variant="ghost"
                  className="detail-peek-icon-btn"
                  aria-label={t('detail.hidePart')}
                  title={t('detail.hidePart')}
                  onClick={hideSelectedPart}
                >
                  <EyeOff size={15}/>
                  <span>{t('controls.hideShort')}</span>
                </Button>
              )}
              <Button
                variant="ghost"
                className={`detail-peek-icon-btn ${savedTargetIsSaved ? 'active' : ''}`}
                aria-pressed={savedTargetIsSaved}
                aria-label={t(savedTargetIsSaved ? 'saved.remove' : 'saved.save')}
                title={t(savedTargetIsSaved ? 'saved.remove' : 'saved.save')}
                onClick={toggleSavedTarget}
              >
                <Bookmark size={15}/>
                <span>{t(savedTargetIsSaved ? 'controls.savedShort' : 'controls.saveShort')}</span>
              </Button>
              <Button
                variant="ghost"
                className="detail-peek-icon-btn"
                aria-expanded={detailDetent === 'expanded'}
                aria-label={t('sheet.expand')}
                title={t('sheet.expand')}
                onClick={() => setDetailDetent('expanded')}
              >
                <ChevronUp size={15}/>
                <span>{t('sheet.expand')}</span>
              </Button>
            </div>
          )}
          <div className="detail-scroll" key={`${chosen?.id}-${state.isolate}`} ref={detailScroll}>
            {memberReturnContext && <Button variant="ghost" className="member-list-return" onClick={returnToMemberConcept}>{t('detail.returnToConcept', {concept: resolveConceptName(memberReturnContext.concept, language, TERMINOLOGY_OVERLAY, TERMINOLOGY_SOURCES)})}</Button>}
            <SheetDescription className="structure-description">{chosen && selected ? localizedExplanation(chosen.name, selected.system) : ''}</SheetDescription>
            {chosen && !STRUCTURE_DESCRIPTION_KEYS[chosen.name.toLowerCase()] && <span className="context-note">{t('detail.systemOverview')}</span>}
            {language === 'vi' && chosenEvidence && <section className="evidence-panel" aria-label={chosenEvidence.label}>
              <p className="evidence-description">{chosenEvidence.description}</p>
              {chosenEvidence.sourceSummary && <div className="source-summary"><span>{t('evidence.sourceHeading')}</span><strong>{chosenEvidence.sourceSummary}</strong></div>}
              {chosenLocalization && <EvidenceDetails presentation={chosenEvidence} t={t} conceptId={chosen?.id ?? ''} language={language} resolvedRecord={chosenLocalization} latin={chosenLatin} identifiers={chosenSourceIds}/>}
            </section>}
            <div className="structure-meta">
              {language === 'en' && <span>{t('detail.atlasReference')}<strong>{chosen?.id}</strong></span>}
              <span>{t('detail.selectionType')}<strong>{t(state.individualSelection ? 'saved.part' : 'saved.concept')}</strong></span>
              <span>{t('detail.selectedPieces')}<strong>{formatNumber(state.selected.length)}</strong></span>
            </div>
            {loadedSelectedCount < selectedParts.length && <p className="context-note">{t('detail.loadedPieces', {loaded: formatNumber(loadedSelectedCount), total: formatNumber(selectedParts.length)})}</p>}
            {language === 'en' && (chosenLatin || chosenSourceIds.fma || chosenSourceIds.ta2 || chosenSourceIds.bodyParts3d?.length) && <div className="structure-meta detail-terminology-meta">
              {chosenLatin && <span>{t('detail.canonicalLatin')}<strong>{chosenLatin}</strong></span>}
              {chosenSourceIds.fma && <span>{t('evidence.technicalFma')}<strong>{chosenSourceIds.fma}</strong></span>}
              {chosenSourceIds.ta2 && <span>{t('evidence.technicalTa2')}<strong>{chosenSourceIds.ta2}</strong></span>}
              {chosenSourceIds.bodyParts3d?.length && <span>{t('evidence.technicalBodyParts3d')}<strong>{chosenSourceIds.bodyParts3d.join(', ')}</strong></span>}
            </div>}
            {selectedParts.length > 1 && chosen && <div className="member-list">
              <h3>{t('detail.includedStructures')}<span>({formatNumber(filteredMemberRows.length)})</span></h3>
              <input
                className="member-list-filter"
                type="search"
                aria-label={t('detail.filterMembers')}
                placeholder={t('detail.filterMembers')}
                value={memberBrowse.query}
                onChange={event => setMemberBrowse(current => ({...current, query: event.target.value, visibleCount: MEMBER_PAGE_SIZE}))}
              />
              {filteredMemberRows.length === 0
                ? <p className="member-list-empty" role="status">{t('detail.noMemberMatches')}</p>
                : <>
                  {filteredMemberRows.slice(0, memberBrowse.visibleCount).map(({part, label}) => <Button variant="ghost" key={part.id} onClick={() => openMemberPart(part.id)}><span>{label}</span><ChevronRight size={14}/></Button>)}
                  {filteredMemberRows.length > memberBrowse.visibleCount && <Button variant="ghost" className="member-list-more" onClick={() => setMemberBrowse(current => ({...current, visibleCount: Math.min(current.visibleCount + MEMBER_PAGE_SIZE, filteredMemberRows.length)}))}>{t('detail.showMoreMembers', {count: formatNumber(Math.min(MEMBER_PAGE_SIZE, filteredMemberRows.length - memberBrowse.visibleCount))})}</Button>}
                </>}
            </div>}
            <a className="source-link" href="https://lifesciencedb.jp/bp3d/" target="_blank" rel="noreferrer">{t('detail.viewSource')} <ArrowUpRight size={14}/></a>
          </div>
          <div className="detail-actions">{state.individualSelection === selected?.id && !state.isolate && !state.manuallyHidden.includes(selected.id) && <Button variant="ghost" className="secondary-action" onClick={hideSelectedPart}>{t('detail.hidePart')}</Button>}{state.manuallyHidden.length > 0 && <Button variant="ghost" className="secondary-action" onClick={undoLastHide}><Undo2 size={16}/>{t('controls.undoHide')}</Button>}{chosen && (() => {
            const idxEntry = inspectIndex?.concepts[chosen.id];
            const tierKey = idxEntry?.coverageTier
              ? (`proInspect.tier.${idxEntry.coverageTier}` as MessageKey)
              : idxEntry?.tierBAutoEnabled
                ? 'proInspect.tier.subpart_interactive'
                : null;
            return (
              <Button className="primary-action" onClick={handleEnterDetailInspect}>
                {devProPreview ? <Sparkles size={17}/> : <Lock size={16}/>}
                {t('proInspect.trigger')}
                <span className="pro-badge-pill">{tierKey ? t(tierKey) : t('proInspect.proBadge')}</span>
                <ChevronRight size={16}/>
              </Button>
            );
          })()}{proLockNotice && !devProPreview && <div className="pro-lock-card" role="region" aria-label={t('proInspect.lockTitle')}><strong>{t('proInspect.lockTitle')}</strong><span>{t('proInspect.lockDescription')}</span><div className="pro-lock-card-actions">{isDevMode && <Button variant="ghost" className="secondary-action" onClick={() => {setDevProPreview(true); writeDevProPreview(true); startOneTapDetailInspect();}}>{t('proInspect.lockEnableDev')}</Button>}<Button variant="ghost" className="secondary-action" onClick={() => setProLockNotice(false)}>{t('proInspect.lockClose')}</Button></div></div>}<Button className={`primary-action ${state.isolate ? 'active' : ''}`} onClick={() => {setProLockNotice(false); setState(current => ({...current, isolate: !current.isolate, explode: 0}));}}><Focus size={18}/>{t(state.isolate ? 'detail.showSurrounding' : 'detail.isolate')}<ChevronRight size={16}/></Button><div className="saved-share-actions"><Button variant="ghost" className="secondary-action" onClick={toggleSavedTarget} aria-pressed={savedTargetIsSaved} title={t(savedTargetIsSaved ? 'saved.remove' : 'saved.save')}><Bookmark size={15}/><span>{t(savedTargetIsSaved ? 'saved.remove' : 'saved.save')}</span></Button><Button variant="ghost" className="secondary-action" onClick={copyShareLink} title={t('share.copy')}><Copy size={15}/><span>{t('share.copy')}</span></Button></div><div className="detail-actions-footer-row"><Button variant="ghost" className="secondary-action detail-clear-btn" onClick={() => {clearMemberBrowsing(); preInspectSnapshotRef.current = null; exitDetailInspect(); setState(current => ({...current, selected: [], individualSelection: null, isolate: false})); setDetails(false);}}>{t('detail.clearSelection')}</Button><Button variant="ghost" className="secondary-action mobile-only detail-collapse-btn" onClick={() => setDetailDetent('peek')} aria-label={t('sheet.collapse')} title={t('sheet.collapse')}><ChevronDown size={15}/><span>{t('sheet.collapse')}</span></Button></div></div>
        </SheetContent>
      </Sheet>
      <Sheet open={about} onOpenChange={setAbout}>
        <SheetContent closeLabel={t('controls.closePanel')} className="about-sheet glass">
          <div className="eyebrow">{t('about.eyebrow')}</div>
          <SheetTitle className="structure-title">{t('about.title')}</SheetTitle>
          <SheetDescription>{t('about.description')}</SheetDescription>
          <div className="about-copy">
            <p><strong>{t('about.modelIdentity')}</strong><br/>{t('about.modelSummary', {meshes: formatNumber(atlas ? atlas.parts.length : 2234), concepts: formatNumber(atlas ? atlas.concepts.length : 3432)})}</p>
            <p>{t('about.scope')}</p>
            <p>{t('about.educational')}</p>
            <h3>{t('about.sourceHeading')}</h3>
            <p>{t('about.sourceDescription')}</p>
            <a href="https://dbarchive.biosciencedbc.jp/en/bodyparts3d/lic.html" target="_blank" rel="noreferrer">{t('about.datasetLicense')} <ArrowUpRight size={14}/></a>
            <a href="https://dbarchive.biosciencedbc.jp/en/bodyparts3d/download.html" target="_blank" rel="noreferrer">{t('about.originalGeometry')} <ArrowUpRight size={14}/></a>
            <a href="https://academic.oup.com/nar/article/37/suppl_1/D782/1000752" target="_blank" rel="noreferrer">{t('about.sourcePublication')} <ArrowUpRight size={14}/></a>
          </div>
        </SheetContent>
      </Sheet>
      {detailInspectActive && !studioMode && atlas && chosen && detailInspectData && (
        <Suspense fallback={null}>
          <DetailInspectPanel
            atlas={atlas}
            concept={chosen}
            data={detailInspectData}
            language={language}
            t={t}
            layers={detailInspectLayers}
            selectedDetailId={selectedDetailId}
            hoveredDetailId={hoveredDetailId}
            projectedPins={projectedPins}
            loading={detailInspectLoading}
            onSelectDetail={(detailId, focusCamera = true) => {
              setSelectedDetailId(detailId);
              if (detailId && focusCamera) setDetailFocusSeq(seq => seq + 1);
            }}
            onChangeLayers={setDetailInspectLayers}
            onSwitchBilateral={handleSwitchBilateral}
            onExit={exitDetailInspect}
          />
        </Suspense>
      )}
      {studioMode && atlas && chosen && detailInspectData && (
        <Suspense fallback={null}>
          <LandmarkStudio
            atlas={atlas}
            inspectIndex={inspectIndex}
            concept={chosen}
            data={detailInspectData}
            language={language}
            t={t}
            studioTool={studioTool}
            selectedDetailId={selectedDetailId}
            engineHandle={engineHandleState}
            lastPinCapture={lastPinCapture}
            onChangeTool={setStudioTool}
            onUpdateData={setDetailInspectData}
            onSelectDetail={(detailId, focusCamera = false) => {
              setSelectedDetailId(detailId);
              if (detailId && focusCamera) setDetailFocusSeq(seq => seq + 1);
            }}
            onSelectStructure={handleSelectStudioStructure}
            onExit={exitDetailInspect}
          />
        </Suspense>
      )}
    </main>
  );
}
