import {
  ChangeDetectionStrategy,
  Component,
  inject,
  signal,
} from '@angular/core';
import { MarkdownType, mdModelCheck } from '@peterjokumsen/ts-md-models';

import { PjLogger } from '@peterjokumsen/ng-services';
import { logUnexpectedContent } from '../fns';
import { HasContent } from '../has-content';

@Component({
  selector: 'pj-mdr-md-image',
  template: `
    @if (imageValue()) {
      <img
        [src]="$safeNavigationMigration(imageValue()?.src)"
        [alt]="$safeNavigationMigration(imageValue()?.alt)"
      />
    }
  `,
  styles: `
    img {
      max-width: 100%;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class MdImageComponent implements HasContent<'image'> {
  private _logger = inject(PjLogger, { optional: true });

  imageValue = signal<MarkdownType<'image'> | null>(null);

  set content(value: HasContent<'image'>['content']) {
    let newImage: MarkdownType<'image'> | null = null;
    if (typeof value !== 'string' && mdModelCheck('image', value)) {
      newImage = value;
    } else {
      logUnexpectedContent('MdImageComponent', value, this._logger?.to);
    }

    this.imageValue.update(() => newImage);
  }
}
