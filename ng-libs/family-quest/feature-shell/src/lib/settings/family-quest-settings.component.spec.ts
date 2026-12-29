import { TestBed } from '@angular/core/testing';
import { FamilyQuestSettingsComponent } from './family-quest-settings.component';

describe('FamilyQuestSettingsComponent', () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [FamilyQuestSettingsComponent],
    }).compileComponents();
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  it('renders accessible theme and independent artwork-style controls', () => {
    const fixture = TestBed.createComponent(FamilyQuestSettingsComponent);
    fixture.detectChanges();

    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelectorAll('input[name="theme"]')).toHaveLength(3);
    expect(element.querySelectorAll('input[name="artStyle"]')).toHaveLength(3);
    expect(element.querySelectorAll('legend')).toHaveLength(2);
    expect(element.textContent).toContain('System');
    expect(element.textContent).toContain('Light');
    expect(element.textContent).toContain('Dark');
    expect(element.textContent).toContain('RPG');
    expect(element.textContent).toContain('Cartoon');
    expect(element.textContent).toContain('Pixel');
    const previewArt = element.querySelector(
      '.preview-art',
    ) as HTMLImageElement;
    expect(previewArt.getAttribute('src')).toBe('/art/hero-hearth.svg');
    expect(previewArt.getAttribute('alt')).toBe('Live artwork style preview');

    const themeRadio = element.querySelector(
      'input[name="theme"][value="dark"]',
    ) as HTMLInputElement;
    themeRadio.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(
      element.querySelector('.preview')?.getAttribute('data-preview-theme'),
    ).toBe('dark');
    expect(
      element.querySelector('.preview')?.getAttribute('data-preview-style'),
    ).toBe('rpg');

    const styleRadio = element.querySelector(
      'input[name="artStyle"][value="pixel"]',
    ) as HTMLInputElement;
    styleRadio.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(
      element.querySelector('.preview')?.getAttribute('data-preview-style'),
    ).toBe('pixel');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.getAttribute('data-art-style')).toBe(
      'pixel',
    );

    fixture.componentInstance.setTheme('light');
    fixture.componentInstance.setArtStyle('cartoon');
    fixture.detectChanges();
    expect(
      element.querySelector('.preview')?.getAttribute('data-preview-theme'),
    ).toBe('light');
    expect(
      element.querySelector('.preview')?.getAttribute('data-preview-style'),
    ).toBe('cartoon');
  });
});
