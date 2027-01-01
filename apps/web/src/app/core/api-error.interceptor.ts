import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { throwError } from 'rxjs';
import { catchError } from 'rxjs/operators';
import { ApiKeyService } from './api-key.service';

let lastToastAt = 0;

/**
 * Attaches the stored X-Api-Key header (when set), prompts for unlock on 401,
 * and surfaces unreachable-backend errors (status 0) via a throttled snackbar.
 */
export const apiErrorInterceptor: HttpInterceptorFn = (req, next) => {
  const snack = inject(MatSnackBar);
  const apiKey = inject(ApiKeyService);
  const key = apiKey.key();
  const authedReq =
    key && req.url.startsWith('/api/')
      ? req.clone({ setHeaders: { 'X-Api-Key': key } })
      : req;

  return next(authedReq).pipe(
    catchError((err: HttpErrorResponse) => {
      if (err.status === 401) {
        apiKey.requireAuth();
      } else if (err.status === 0 && Date.now() - lastToastAt > 5000) {
        lastToastAt = Date.now();
        snack.open(
          'Cannot reach the Media Purge API — is the server running?',
          'OK',
          { duration: 8000 },
        );
      }
      return throwError(() => err);
    }),
  );
};
