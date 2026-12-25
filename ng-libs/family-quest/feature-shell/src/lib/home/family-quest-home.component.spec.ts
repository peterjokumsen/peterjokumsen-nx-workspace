import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { FamilyQuestHomeComponent } from './family-quest-home.component';

describe('FamilyQuestHomeComponent', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [FamilyQuestHomeComponent],
      providers: [provideRouter([])],
    }).compileComponents();
  });

  it('renders the synthetic local preview message', () => {
    const fixture = TestBed.createComponent(FamilyQuestHomeComponent);
    fixture.detectChanges();

    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('h1')?.textContent).toContain(
      'Cozy adventures for the whole guild',
    );
    expect(element.textContent).toContain('deterministic synthetic data');
    expect(element.querySelector('a')?.getAttribute('href')).toBe('/quests');
  });
});
