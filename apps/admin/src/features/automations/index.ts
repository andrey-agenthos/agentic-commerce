// The public surface of the automations feature (F19 §12.0.3, FE-02).
export { AutomationsTab } from './components/automations-tab';
export { RecipeSetup } from './components/recipe-setup';
export { AutomationEditorPage } from './pages/automation-editor-page';
export { automationsMessages } from './lib/messages';
export { editorMessages } from './lib/editor-messages';
export { setupMessages, recipeNames } from './lib/setup-messages';
export { insertStep, removeStep, stepNumbers } from './lib/graph';
