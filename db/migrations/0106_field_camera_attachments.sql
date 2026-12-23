-- Additional JPEGs use the same declaration, verification and access controls.
alter table collection_files
  drop constraint collection_files_kind_check,
  drop constraint collection_files_check,
  add constraint collection_files_kind_check check (kind in ('signature','signature_strokes','thumbprint','family_photo','document')),
  add constraint collection_files_content_check check (
    (kind = 'signature' and content_type = 'image/png')
    or (kind = 'signature_strokes' and content_type = 'application/json')
    or (kind in ('thumbprint','family_photo','document') and content_type = 'image/jpeg')
  );
