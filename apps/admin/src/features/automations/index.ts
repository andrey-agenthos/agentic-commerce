// The public surface of the automations feature (F19 §12.0.3, FE-02).
export { AutomationsTab } from './components/automations-tab';
export { RecipeSetupPage } from './pages/recipe-setup-page';
export { AutomationEditorPage } from './pages/automation-editor-page';
export { automationsMessages } from './lib/messages';
export { editorMessages } from './lib/editor-messages';
export { setupMessages, recipeNames } from './lib/setup-messages';
export { canvasMessages } from './lib/canvas-messages';
export { connect, insertStep, removeStep, stepNumbers } from './lib/graph';
export { EMPTY_HISTORY, record, redo, undo } from './lib/history';
export { dropTarget, mapInTheWay, resolvePositions } from './lib/geometry';
export { setupPreview } from './lib/setup-preview';
export { OverviewMap } from './components/canvas/overview-map';
