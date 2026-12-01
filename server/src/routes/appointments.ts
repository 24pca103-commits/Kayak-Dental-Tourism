import { Router } from 'express';
import {
  getAppointments,
  getAppointmentStats,
  createAppointment,
  updateAppointment,
  deleteAppointment,
  getBookedSlots,
  bookVisitFromConsultation,
  upload,
  uploadAppointmentFiles,
} from '../controllers/appointmentController';
import { protect, adminOnly } from '../middleware/auth';

const router = Router();

// Public – book appointment, upload files & check booked slots
router.post('/upload', (req, res, next) => {
  upload.array('files', 5)(req, res, (err) => {
    if (err) {
      const message =
        err.code === 'LIMIT_FILE_SIZE'
          ? 'File is too large (maximum 100MB).'
          : err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE'
            ? 'You can upload up to 5 files at a time.'
            : err.message || 'File upload failed.';
      return res.status(400).json({ success: false, files: [], message });
    }
    next();
  });
}, uploadAppointmentFiles);
router.post('/', createAppointment);
router.get('/booked-slots', getBookedSlots);

// Admin protected
router.get('/', protect, adminOnly, getAppointments);
router.get('/stats', protect, adminOnly, getAppointmentStats);
router.put('/:id', protect, adminOnly, updateAppointment);
router.post('/:id/book-visit', protect, adminOnly, bookVisitFromConsultation);
router.delete('/:id', protect, adminOnly, deleteAppointment);

export default router;

