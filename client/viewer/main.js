import { AppState } from './appState.js';
import { EmbeddingVisualizer } from './EmbeddingVisualizer.js';
import { UIController } from './uiController.js';

function deriveTitle(sources) {
    if (!sources || sources.length === 0) return 'Untitled Visualization';
    if (sources.length === 1) return sources[0].label;
    return `${sources.length} sources: ${sources.map((s) => s.label).join(', ')}`;
}

class App {
    constructor() {
        this.state = new AppState();
        this.visualizer = new EmbeddingVisualizer({ containerId: 'visualization-container' });
        this.ui = new UIController(this.state, {
            onLoadFile: this.handleLoadFile.bind(this),
            onToggleLabels: this.handleToggleLabels.bind(this),
            onSearchChange: this.handleSearchChange.bind(this),
            onSearchCaseSensitiveChange: this.handleSearchCaseSensitiveChange.bind(this),
            onTimeRangeChange: this.handleTimeRangeChange.bind(this),
            onSourceVisibilityChange: this.handleSourceVisibilityChange.bind(this),
            onSourceNameChange: this.handleSourceNameChange.bind(this),
            onSourceNegativeSpaceToggle: this.handleSourceNegativeSpaceToggle.bind(this),
        });
        this.ui.init();

        const params = new URLSearchParams(window.location.search);
        const dataUrl = params.get('data');
        if (dataUrl) this.loadFromUrl(dataUrl);
    }

    loadData(data, fallbackTitle) {
        const title = deriveTitle(data.sources) || fallbackTitle || 'Untitled Visualization';
        this.state.loadFromPipelineOutput(data, title);
        this.ui.hideEmptyState();
        this.ui.updateVisualizationTitle(this.state.visualizationName);
        this.ui.showSourceInfo(this.state.sources);
        this.ui.renderSourceManager(this.state.sources, this.state.hiddenSources, this.state.negativeSpaceSource);
        this.ui.setupTimeline(this.state.minTime, this.state.maxTime, this.state.allItems);
        this.visualizer.updateData(this.state.allItems, this.state.data2D);
        this.visualizer.updateTheme(this.state.arePointLabelsVisible);
        this.applyFiltersAndRender();
    }

    async loadFromUrl(url) {
        this.ui.showStatus(`Loading ${url}...`);
        try {
            const res = await fetch(url);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = await res.json();
            this.loadData(data, url.split('/').pop());
            this.ui.clearStatus();
        } catch (err) {
            this.ui.showError(`Could not load "${url}": ${err.message}`);
        }
    }

    async handleLoadFile(file) {
        try {
            const data = JSON.parse(await file.text());
            this.loadData(data, file.name);
            this.ui.clearStatus();
        } catch (err) {
            this.ui.showError(`Could not read "${file.name}": ${err.message}`);
        }
    }

    handleToggleLabels() {
        this.state.arePointLabelsVisible = !this.state.arePointLabelsVisible;
        this.visualizer.updateTheme(this.state.arePointLabelsVisible);
    }

    handleSearchChange(query) {
        this.state.searchQuery = query;
        this.applyFiltersAndRender();
    }

    handleSearchCaseSensitiveChange(isCaseSensitive) {
        this.state.isSearchCaseSensitive = isCaseSensitive;
        this.applyFiltersAndRender();
    }

    handleTimeRangeChange(start, end) {
        this.state.filterStartTime = start;
        this.state.filterEndTime = end;
        this.applyFiltersAndRender();
    }

    handleSourceVisibilityChange(sourceLabel, isVisible) {
        if (isVisible) this.state.hiddenSources.delete(sourceLabel);
        else this.state.hiddenSources.add(sourceLabel);
        this.applyFiltersAndRender();
    }

    handleSourceNameChange(index, newName) {
        this.state.renameSource(index, newName);
        this.ui.updateVisualizationTitle(deriveTitle(this.state.sources));
        this.ui.showSourceInfo(this.state.sources);
        this.ui.renderSourceManager(this.state.sources, this.state.hiddenSources, this.state.negativeSpaceSource);
        this.visualizer.updateData(this.state.allItems, this.state.data2D);
        this.applyFiltersAndRender();
    }

    handleSourceNegativeSpaceToggle(sourceLabel) {
        this.state.negativeSpaceSource = this.state.negativeSpaceSource === sourceLabel ? null : sourceLabel;
        this.ui.renderSourceManager(this.state.sources, this.state.hiddenSources, this.state.negativeSpaceSource);
        this.applyFiltersAndRender();
    }

    applyFiltersAndRender() {
        const { items, coords, indices, highlights } = this.state.getFilteredView();
        this.visualizer.updateFilteredView(items, coords, highlights, this.state.negativeSpaceSource);
        this.ui.renderResponseList(items, indices, highlights);
    }
}

new App();
