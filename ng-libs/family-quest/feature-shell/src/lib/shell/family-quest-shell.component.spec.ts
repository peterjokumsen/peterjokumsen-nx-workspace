import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { FamilyQuestShellComponent } from './family-quest-shell.component';

describe('FamilyQuestShellComponent', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [FamilyQuestShellComponent],
      providers: [provideRouter([])],
    }).compileComponents();
  });

  it('renders the shell navigation and content outlet', () => {
    const fixture = TestBed.createComponent(FamilyQuestShellComponent);
    fixture.detectChanges();

    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('.brand')?.textContent).toContain(
      'Family Quest',
    );
    expect(element.querySelector('nav')?.getAttribute('aria-label')).toBe(
      'Primary',
    );
    expect(element.querySelectorAll('a')).toHaveLength(2);
    expect(element.querySelector('router-outlet')).toBeTruthy();
  });
});
